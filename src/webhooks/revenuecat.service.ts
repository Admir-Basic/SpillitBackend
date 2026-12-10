import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type ProductType, type Store } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { CoinsService, type CoinResult } from '../economy/coins.service.js';
import { PackGrantService, type GrantedPack } from '../economy/pack-grant.service.js';
import { PremiumService } from '../economy/premium.service.js';
import { RealtimeEmitter } from '../realtime/realtime.emitter.js';

/** The part of a RevenueCat webhook event we use (https://www.revenuecat.com/docs/integrations/webhooks/event-types-and-fields). */
export interface RevenueCatEvent {
  id: string;
  type: string;
  app_user_id: string;
  original_app_user_id?: string;
  product_id?: string;
  transaction_id?: string;
  original_transaction_id?: string;
  store?: string;
  environment?: string;
  price?: number | null;
  price_in_purchased_currency?: number | null;
  currency?: string | null;
  country_code?: string | null;
  cancel_reason?: string | null;
  subscriber_attributes?: Record<string, { value: string }>;
}

const PURCHASE_TYPES = new Set(['INITIAL_PURCHASE', 'NON_RENEWING_PURCHASE']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Group products whose group attribute is missing/invalid still deliver value: coins instead. */
const PREMIUM_GROUP_FALLBACK_COINS = 12_000;

/**
 * Real-money purchases (PLAN §7.2). The app buys through RevenueCat with `Purchases.logIn(<our userId>)` and, for group
 * products (pack_*, premium_group), sets the subscriber attribute `groupId` right before buying. RevenueCat calls this
 * webhook; we record a Purchase (transactionId + rcEventId are unique → idempotent) and deliver: coins, a pack for the
 * group, premium profile/group. Refunds (CANCELLATION with cancel_reason CUSTOMER_SUPPORT) take it back.
 * The app never grants anything itself.
 */
@Injectable()
export class RevenueCatService {
  private readonly logger = new Logger(RevenueCatService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly coins: CoinsService,
    private readonly packs: PackGrantService,
    private readonly premium: PremiumService,
    private readonly realtime: RealtimeEmitter,
  ) {}

  async handle(event: RevenueCatEvent): Promise<{ status: string }> {
    if (event.type === 'TEST') return { status: 'test' };
    if (PURCHASE_TYPES.has(event.type)) return this.purchase(event);
    if (event.type === 'CANCELLATION' && event.cancel_reason === 'CUSTOMER_SUPPORT') return this.refund(event);
    return { status: 'ignored' };
  }

  private async purchase(e: RevenueCatEvent): Promise<{ status: string }> {
    const userId = e.app_user_id;
    const transactionId = e.transaction_id ?? e.id;
    if (!UUID.test(userId) || !e.product_id) return { status: 'ignored' };
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) {
      this.logger.warn(`RevenueCat ${e.id}: unknown user ${userId}`);
      return { status: 'unknown-user' };
    }
    const { store: storeCfg } = await this.config.getPublicConfig();
    const coinProduct = storeCfg.coinProducts.find((c) => c.productId === e.product_id);
    const pack = coinProduct ? null : await this.prisma.pack.findFirst({ where: { iapProductId: e.product_id } });
    const productType: ProductType | null = coinProduct
      ? 'COINS'
      : pack
        ? 'PACK'
        : e.product_id === storeCfg.premiumProfileProductId
          ? 'PREMIUM_PROFILE'
          : e.product_id === storeCfg.premiumGroupProductId
            ? 'PREMIUM_GROUP'
            : null;
    if (!productType) {
      this.logger.warn(`RevenueCat ${e.id}: unknown product ${e.product_id}`);
      return { status: 'unknown-product' };
    }
    const attrGroup = e.subscriber_attributes?.groupId?.value;
    const groupId = attrGroup && UUID.test(attrGroup) ? await this.memberGroup(userId, attrGroup) : null;

    let coinResult: CoinResult | null = null;
    let granted: GrantedPack | null = null;
    let premiumGranted: 'PROFILE' | 'GROUP' | null = null;
    try {
      await this.prisma.$transaction(async (tx) => {
        const purchase = await tx.purchase.create({
          data: {
            userId,
            groupId: productType === 'PACK' || productType === 'PREMIUM_GROUP' ? groupId : null,
            store: storeOf(e.store),
            productId: e.product_id!,
            productType,
            transactionId,
            priceAmount: e.price_in_purchased_currency ?? null,
            currency: e.currency ?? null,
            priceUsd: e.price ?? null,
            country: e.country_code ?? null,
            rcEventId: e.id,
          },
        });
        const credit = (amount: number) =>
          this.coins.apply(tx, {
            userId,
            amount,
            reason: 'IAP_PURCHASE',
            refType: 'purchase',
            refId: purchase.id,
            idempotencyKey: `iap:${transactionId}`,
          });

        if (coinProduct) coinResult = await credit(coinProduct.coins);
        else if (productType === 'PREMIUM_PROFILE') {
          await this.premium.grantProfile(tx, userId, 'IAP');
          premiumGranted = 'PROFILE';
        } else if (productType === 'PREMIUM_GROUP') {
          if (groupId) {
            await this.premium.grantGroup(tx, groupId, userId, 'IAP');
            premiumGranted = 'GROUP';
          } else coinResult = await credit(PREMIUM_GROUP_FALLBACK_COINS);
        } else if (pack) {
          const canGrant = groupId ? await this.packGrantable(tx, groupId, pack) : false;
          if (groupId && canGrant) {
            granted = await this.packs.grant(tx, { groupId, packId: pack.id, userId, paidWith: 'IAP', purchaseId: purchase.id });
          } else {
            // No usable group (or the pack is still active there): the money isn't lost — the pack's coin price instead.
            coinResult = await credit(pack.priceCoins);
          }
        }
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return { status: 'duplicate' };
      throw err;
    }
    if (coinResult) this.coins.notify(userId, coinResult, 'IAP_PURCHASE');
    if (granted) await this.packs.announce(granted);
    if (premiumGranted) this.premiumEvent(userId, premiumGranted === 'GROUP' ? groupId : null, true);
    return { status: 'ok' };
  }

  private async refund(e: RevenueCatEvent): Promise<{ status: string }> {
    const transactionId = e.transaction_id ?? e.original_transaction_id;
    if (!transactionId) return { status: 'ignored' };
    const purchase = await this.prisma.purchase.findUnique({
      where: { transactionId },
      include: { groupPack: { include: { pack: { select: { mode: true } } } } },
    });
    if (!purchase || purchase.status === 'REFUNDED') return { status: 'ignored' };

    let coinResult: CoinResult | null = null;
    await this.prisma.$transaction(async (tx) => {
      await tx.purchase.update({ where: { id: purchase.id }, data: { status: 'REFUNDED', refundedAt: new Date() } });
      const given = await tx.coinTransaction.findUnique({ where: { idempotencyKey: `iap:${transactionId}` } });
      if (given && given.amount > 0) {
        coinResult = await this.coins.apply(tx, {
          userId: purchase.userId,
          amount: -given.amount,
          reason: 'IAP_REFUND',
          refType: 'purchase',
          refId: purchase.id,
          idempotencyKey: `iap-refund:${transactionId}`,
          allowNegative: true,
        });
      }
      if (purchase.groupPack?.pack.mode === 'QUICK') {
        // Quick game pack: ownership is the GroupPack itself — a refund takes it away.
        await tx.groupPack.delete({ where: { id: purchase.groupPack.id } });
      } else if (purchase.groupPack) {
        await tx.groupPack.update({ where: { id: purchase.groupPack.id }, data: { remainingQuestions: 0 } });
      }
      if (purchase.productType === 'PREMIUM_PROFILE') await this.premium.revoke(tx, { userId: purchase.userId, type: 'PREMIUM_PROFILE' });
      if (purchase.productType === 'PREMIUM_GROUP' && purchase.groupId) {
        await this.premium.revoke(tx, { groupId: purchase.groupId, type: 'PREMIUM_GROUP' });
      }
    });
    if (coinResult) this.coins.notify(purchase.userId, coinResult, 'IAP_REFUND');
    if (purchase.productType === 'PREMIUM_PROFILE') this.premiumEvent(purchase.userId, null, false);
    if (purchase.productType === 'PREMIUM_GROUP' && purchase.groupId) this.premiumEvent(purchase.userId, purchase.groupId, false);
    return { status: 'refunded' };
  }

  private premiumEvent(userId: string, groupId: string | null, isPremium: boolean): void {
    const e = { scope: groupId ? ('GROUP' as const) : ('PROFILE' as const), groupId, isPremium };
    this.realtime.toUser(userId, 'premium:updated', e);
    if (groupId) this.realtime.toGroup(groupId, 'premium:updated', e);
  }

  private async memberGroup(userId: string, groupId: string): Promise<string | null> {
    const m = await this.prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId } },
      select: { leftAt: true, group: { select: { deletedAt: true } } },
    });
    return m && !m.leftAt && !m.group.deletedAt ? groupId : null;
  }

  private async packGrantable(tx: Prisma.TransactionClient, groupId: string, pack: Parameters<PackGrantService['assertAvailable']>[2]) {
    try {
      await this.packs.assertAvailable(tx, groupId, pack);
      return true;
    } catch {
      return false;
    }
  }
}

function storeOf(store: string | undefined): Store {
  return store === 'APP_STORE' || store === 'MAC_APP_STORE' ? 'APP_STORE' : 'PLAY_STORE';
}
