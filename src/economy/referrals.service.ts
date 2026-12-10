import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { PushQueue } from '../push/push.queue.js';
import { CoinsService } from './coins.service.js';
import { PremiumService } from './premium.service.js';

type Tx = Prisma.TransactionClient;

/**
 * Referral program (PLAN §7.1, §7.3). Every member's invite link carries their referral code (`?r=<code>`).
 * A NEW account (younger than limits.referralWindowDays, no votes yet) joining through it is linked to the inviter;
 * when the invitee votes for the first time the referral qualifies → inviter +rewards.referral coins
 * (max rewards.referralPerMonth per 30 days) and, at limits.referralsForPremium qualified friends, a free premium profile.
 */
@Injectable()
export class ReferralsService {
  private readonly logger = new Logger(ReferralsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly coins: CoinsService,
    private readonly premium: PremiumService,
    private readonly push: PushQueue,
  ) {}

  /** Called when a user joins / asks to join a group with a referral code. Never throws. */
  async record(inviteeId: string, code: string | undefined, groupId: string | null): Promise<void> {
    if (!code) return;
    try {
      const { limits, features } = await this.config.getPublicConfig();
      if (features.referrals === false) return;
      const [inviter, invitee] = await Promise.all([
        this.prisma.user.findUnique({ where: { referralCode: code.trim().toUpperCase() }, select: { id: true } }),
        this.prisma.user.findUnique({
          where: { id: inviteeId },
          select: { createdAt: true, referralReceived: { select: { id: true } }, _count: { select: { answers: true } } },
        }),
      ]);
      if (!inviter || !invitee || inviter.id === inviteeId || invitee.referralReceived) return;
      if (invitee._count.answers > 0) return;
      if (Date.now() - invitee.createdAt.getTime() > limits.referralWindowDays * 86_400_000) return;
      await this.prisma.$transaction([
        this.prisma.referral.create({ data: { inviterId: inviter.id, inviteeId, groupId } }),
        this.prisma.user.update({ where: { id: inviteeId }, data: { referredById: inviter.id } }),
      ]);
    } catch (err) {
      // Unique violation = already referred; anything else must not break joining.
      this.logger.debug(`referral not recorded: ${(err as Error).message}`);
    }
  }

  /**
   * Invitee voted: qualify the referral and reward the inviter. Runs inside the answer transaction;
   * returns the inviter's coin result for a live update after commit.
   */
  async qualifyOnAnswer(tx: Tx, inviteeId: string): Promise<{ inviterId: string; balance: number; delta: number } | null> {
    const ref = await tx.referral.findUnique({ where: { inviteeId } });
    if (!ref || ref.qualifiedAt) return null;
    const { rewards, limits } = await this.config.getPublicConfig();
    await tx.referral.update({ where: { id: ref.id }, data: { qualifiedAt: new Date() } });

    const since = new Date(Date.now() - 30 * 86_400_000);
    const rewardedRecently = await tx.referral.count({
      where: { inviterId: ref.inviterId, rewardedAt: { gte: since } },
    });
    let out: { inviterId: string; balance: number; delta: number } | null = null;
    if (rewards.referral > 0 && rewardedRecently < rewards.referralPerMonth) {
      const r = await this.coins.apply(tx, {
        userId: ref.inviterId,
        amount: rewards.referral,
        reason: 'REFERRAL',
        refType: 'referral',
        refId: ref.id,
        idempotencyKey: `referral:${ref.id}`,
      });
      await tx.referral.update({ where: { id: ref.id }, data: { rewardedAt: new Date() } });
      if (r.applied) out = { inviterId: ref.inviterId, balance: r.balance, delta: r.delta };
    }
    const qualified = await tx.referral.count({ where: { inviterId: ref.inviterId, qualifiedAt: { not: null } } });
    if (qualified >= limits.referralsForPremium) await this.premium.grantProfile(tx, ref.inviterId, 'REFERRAL');
    return out;
  }

  /** After the answer transaction committed. */
  afterQualified(out: { inviterId: string; balance: number; delta: number } | null): void {
    if (!out) return;
    this.coins.notify(out.inviterId, { balance: out.balance, delta: out.delta, applied: true }, 'REFERRAL');
    void this.push.enqueue({
      kind: 'referralReward',
      userIds: [out.inviterId],
      vars: { count: out.delta },
      data: { type: 'coins' },
    });
  }

  async summary(userId: string): Promise<{ code: string; qualified: number; pending: number; neededForPremium: number }> {
    const { limits } = await this.config.getPublicConfig();
    const [user, qualified, total] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { referralCode: true } }),
      this.prisma.referral.count({ where: { inviterId: userId, qualifiedAt: { not: null } } }),
      this.prisma.referral.count({ where: { inviterId: userId } }),
    ]);
    return { code: user.referralCode, qualified, pending: total - qualified, neededForPremium: limits.referralsForPremium };
  }
}
