import { Injectable } from '@nestjs/common';
import type { Pack } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { GroupAccessService } from '../groups/group-access.service.js';
import { CoinsService, type CoinResult } from '../economy/coins.service.js';
import { PackGrantService, type GrantedPack } from '../economy/pack-grant.service.js';
import { notFound } from '../common/errors.js';
import { normalizeLocale, pickText } from '../common/i18n.js';
import type {
  ActiveGroupPack,
  GroupPacksResponse,
  PackCard,
  PackDetail,
  UnlockPackRequest,
  UnlockPackResult,
} from './packs.schemas.js';

export interface CardContext {
  locales: string[];
  allowAdult: boolean;
  memberCount: number;
  isActive: boolean;
  owned: Set<string>;
  remaining: Map<string, number>;
}

/** Packs tab (PLAN §4.6, §5.2): catalog per section with the group's status, detail, unlock with coins. */
@Injectable()
export class PacksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly access: GroupAccessService,
    private readonly coins: CoinsService,
    private readonly grants: PackGrantService,
  ) {}

  async list(groupId: string, userId: string): Promise<GroupPacksResponse> {
    const ctx = await this.context(groupId, userId);
    const [sections, packs, bought, me] = await Promise.all([
      this.prisma.packSection.findMany({ where: { isActive: true }, orderBy: { order: 'asc' } }),
      this.prisma.pack.findMany({ where: { isActive: true, isSystem: false }, orderBy: [{ order: 'asc' }, { createdAt: 'asc' }] }),
      this.prisma.groupPack.findMany({
        where: { groupId, pack: { mode: 'DAILY' } },
        orderBy: { boughtAt: 'desc' },
        include: { pack: true, boughtBy: { select: { id: true } } },
      }),
      this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { coinBalance: true } }),
    ]);
    const nicknames = new Map(
      (await this.prisma.groupMember.findMany({ where: { groupId }, select: { userId: true, nickname: true } })).map((m) => [
        m.userId,
        m.nickname,
      ]),
    );
    // Hide 18+ packs entirely while the group doesn't allow them? No — show them locked so people know they exist.
    const visible = packs;
    return {
      played: bought.map(
        (gp): ActiveGroupPack => ({
          groupPackId: gp.id,
          pack: this.card(gp.pack, ctx.ctx),
          boughtBy: gp.boughtById ? { userId: gp.boughtById, nickname: nicknames.get(gp.boughtById) ?? '?' } : null,
          paidWith: gp.paidWith,
          boughtAt: gp.boughtAt.toISOString(),
          totalQuestions: gp.totalQuestions,
          remainingQuestions: gp.remainingQuestions,
        }),
      ),
      sections: sections
        .map((s) => ({
          key: s.key,
          name: pickText(s.name, ...ctx.ctx.locales),
          emoji: s.emoji,
          packs: visible.filter((p) => p.sectionId === s.id).map((p) => this.card(p, ctx.ctx)),
        }))
        .filter((s) => s.packs.length > 0),
      balance: me.coinBalance,
    };
  }

  async detail(groupId: string, slug: string, userId: string): Promise<PackDetail> {
    const ctx = await this.context(groupId, userId);
    const pack = await this.prisma.pack.findUnique({ where: { slug } });
    if (!pack || !pack.isActive || pack.isSystem) throw notFound('Pack not found');
    const [poolSize, me, members] = await Promise.all([
      this.prisma.questionTemplate.count({ where: { packId: pack.id, isActive: true } }),
      this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { coinBalance: true } }),
      this.prisma.groupMember.findMany({ where: { groupId, leftAt: null }, select: { nickname: true }, orderBy: { joinedAt: 'asc' } }),
    ]);
    const examples = examplesOf(pack, ctx.ctx.locales).map((e) => fillNames(e, members.map((m) => m.nickname)));
    return {
      pack: this.card(pack, ctx.ctx),
      description: pack.description ? pickText(pack.description, ...ctx.ctx.locales) : null,
      examples,
      poolSize,
      balance: me.coinBalance,
    };
  }

  /** Any member can unlock a pack for the whole group with coins ("one buys, everyone plays"). */
  async unlock(groupId: string, slug: string, userId: string, input: UnlockPackRequest): Promise<UnlockPackResult> {
    await this.access.requireMember(groupId, userId);
    const pack = await this.prisma.pack.findUnique({ where: { slug } });
    if (!pack) throw notFound('Pack not found');
    const key = `unlock:${userId}:${input.idempotencyKey}`;

    let granted: GrantedPack | null = null;
    let paid: CoinResult | null = null;
    const result = await this.prisma.$transaction(async (tx) => {
      // Retry of an unlock that already went through → same answer, no second charge.
      const done = await tx.coinTransaction.findUnique({ where: { idempotencyKey: key } });
      if (done?.refId) {
        const gp = await tx.groupPack.findUniqueOrThrow({ where: { id: done.refId } });
        const first = await tx.groupQuestion.findFirst({ where: { groupPackId: gp.id }, orderBy: { createdAt: 'asc' }, select: { id: true } });
        return { groupPackId: gp.id, firstQuestionId: first?.id ?? null, balance: done.balanceAfter };
      }
      // Lock the group row so two members can't unlock the same pack at once.
      await tx.$queryRaw`SELECT id FROM "Group" WHERE id = ${groupId}::uuid FOR UPDATE`;
      await this.grants.assertAvailable(tx, groupId, pack);
      const free = pack.priceCoins === 0;
      granted = await this.grants.grant(tx, { groupId, packId: pack.id, userId, paidWith: free ? 'FREE' : 'COINS' });
      if (!free) {
        paid = await this.coins.apply(tx, {
          userId,
          amount: -pack.priceCoins,
          reason: 'PACK_UNLOCK',
          refType: 'groupPack',
          refId: granted.groupPackId,
          idempotencyKey: key,
        });
      }
      const balance =
        (paid as CoinResult | null)?.balance ??
        (await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { coinBalance: true } })).coinBalance;
      return { groupPackId: granted.groupPackId, firstQuestionId: granted.firstQuestionId, balance };
    });
    if (paid) this.coins.notify(userId, paid, 'PACK_UNLOCK');
    if (granted) await this.grants.announce(granted);
    return result;
  }

  /** Card context for this viewer and group (also used by quick games for their pack cards). */
  async context(groupId: string, userId: string): Promise<{ ctx: CardContext }> {
    const { group } = await this.access.requireMember(groupId, userId);
    const { limits } = await this.config.getPublicConfig();
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { locale: true } });
    const gps = await this.prisma.groupPack.findMany({ where: { groupId }, select: { packId: true, remainingQuestions: true } });
    const remaining = new Map<string, number>();
    for (const gp of gps) if (gp.remainingQuestions > 0) remaining.set(gp.packId, gp.remainingQuestions);
    return {
      ctx: {
        locales: [normalizeLocale(user?.locale), group.locale],
        allowAdult: group.allowAdult,
        memberCount: group.memberCount,
        isActive: group.memberCount >= limits.minActiveMembers,
        owned: new Set(gps.map((g) => g.packId)),
        remaining,
      },
    };
  }

  card(p: Pack, ctx: CardContext): PackCard {
    const lock: PackCard['lock'] = !ctx.isActive
      ? 'INACTIVE'
      : p.ageRating === 'AGE_18' && !ctx.allowAdult
        ? 'AGE'
        : ctx.memberCount < p.minMembers
          ? 'MEMBERS'
          : null;
    return {
      slug: p.slug,
      name: pickText(p.name, ...ctx.locales),
      subtitle: p.subtitle ? pickText(p.subtitle, ...ctx.locales) : null,
      emoji: p.emoji,
      iconUrl: p.iconUrl,
      color: Array.isArray(p.color) ? (p.color as string[]) : null,
      priceCoins: p.priceCoins,
      iapProductId: p.iapProductId,
      questionsPerPurchase: p.questionsPerPurchase,
      ageRating: p.ageRating,
      minMembers: p.minMembers,
      isNew: p.isNew,
      isOffer: p.isOffer && (!p.offerEndsAt || p.offerEndsAt > new Date()),
      offerEndsAt: p.offerEndsAt?.toISOString() ?? null,
      owned: ctx.owned.has(p.id),
      remaining: ctx.remaining.get(p.id) ?? null,
      lock,
      mode: p.mode,
    };
  }
}

function examplesOf(pack: Pack, locales: string[]): string[] {
  const ex = pack.examples as Record<string, string[]> | null;
  if (!ex) return [];
  for (const l of [...locales, 'en']) if (Array.isArray(ex[l]) && ex[l].length) return ex[l];
  return [];
}

/** {X} / {A} / {B} in example texts → names from the group (so "What would {X} do?" reads naturally). */
function fillNames(text: string, names: string[]): string {
  const pool = names.length ? names : ['Alex', 'Sam'];
  let i = 0;
  return text.replace(/\{([A-Z])\}/g, () => pool[i++ % pool.length]!);
}
