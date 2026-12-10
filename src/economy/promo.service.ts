import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RealtimeEmitter } from '../realtime/realtime.emitter.js';
import { badRequest, conflict, forbidden } from '../common/errors.js';
import { normalizeLocale, pickText } from '../common/i18n.js';
import { CoinsService } from './coins.service.js';
import { PackGrantService, type GrantedPack } from './pack-grant.service.js';
import { PremiumService } from './premium.service.js';
import type { PromoRedeemRequest, PromoRedeemResult } from './economy.schemas.js';

/** Promo codes (PLAN §7.1): coins, a pack for one of my groups, and/or premium profile — once per user per code. */
@Injectable()
export class PromoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly coins: CoinsService,
    private readonly packs: PackGrantService,
    private readonly premium: PremiumService,
    private readonly realtime: RealtimeEmitter,
  ) {}

  async redeem(userId: string, input: PromoRedeemRequest): Promise<PromoRedeemResult> {
    const code = input.code.trim().toUpperCase();
    let granted: GrantedPack | null = null;
    let coinResult: { balance: number; delta: number; applied: boolean } | null = null;

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const [promo] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "PromoCode" WHERE upper(code) = ${code} FOR UPDATE`;
        if (!promo) throw badRequest('PROMO_INVALID', 'Unknown code');
        const p = await tx.promoCode.findUniqueOrThrow({ where: { id: promo.id }, include: { pack: true } });
        if (p.expiresAt && p.expiresAt < new Date()) throw badRequest('PROMO_INVALID', 'Code expired');
        if (p.usedCount >= p.maxUses) throw conflict('PROMO_USED', 'Code fully used');
        await tx.promoRedemption.create({ data: { promoCodeId: p.id, userId } });
        await tx.promoCode.update({ where: { id: p.id }, data: { usedCount: { increment: 1 } } });

        let packOut: PromoRedeemResult['pack'] = null;
        if (p.pack) {
          if (!input.groupId) throw badRequest('PROMO_NEEDS_GROUP', 'Pick a group for this pack');
          const member = await tx.groupMember.findUnique({
            where: { groupId_userId: { groupId: input.groupId, userId } },
            select: { leftAt: true },
          });
          if (!member || member.leftAt) throw forbidden('NOT_A_MEMBER', 'Not a member of this group');
          await this.packs.assertAvailable(tx, input.groupId, p.pack);
          granted = await this.packs.grant(tx, { groupId: input.groupId, packId: p.pack.id, userId, paidWith: 'PROMO' });
          const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { locale: true } });
          packOut = { slug: p.pack.slug, name: pickText(p.pack.name, normalizeLocale(user.locale)), groupId: input.groupId };
        }
        if (p.coins && p.coins > 0) {
          coinResult = await this.coins.apply(tx, {
            userId,
            amount: p.coins,
            reason: 'PROMO_CODE',
            refType: 'promo',
            refId: p.id,
            idempotencyKey: `promo:${p.id}:${userId}`,
          });
        }
        const premium = p.premium ? await this.premium.grantProfile(tx, userId, 'PROMO') : false;
        const balance =
          (coinResult as { balance: number } | null)?.balance ??
          (await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { coinBalance: true } })).coinBalance;
        return { coins: p.coins ?? 0, balance, pack: packOut, premium };
      });
      if (coinResult) this.coins.notify(userId, coinResult, 'PROMO_CODE');
      if (granted) await this.packs.announce(granted);
      if (result.premium) this.realtime.toUser(userId, 'premium:updated', { scope: 'PROFILE', groupId: null, isPremium: true });
      return result;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw conflict('PROMO_USED', 'You already used this code');
      }
      throw e;
    }
  }
}
