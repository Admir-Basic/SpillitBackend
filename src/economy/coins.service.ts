import { Injectable } from '@nestjs/common';
import { Prisma, type CoinReason } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { RealtimeEmitter } from '../realtime/realtime.emitter.js';
import { conflict } from '../common/errors.js';
import { formatDate, localDate, zonedToUtc } from '../common/time.js';

type Tx = Prisma.TransactionClient;

export interface CoinChange {
  userId: string;
  /** + earn / − spend. */
  amount: number;
  reason: CoinReason;
  refType?: string;
  refId?: string;
  /** Same key twice = applied once (webhooks, ad callbacks, client retries). */
  idempotencyKey?: string;
  /** Refunds may push the balance below zero; everything else fails with INSUFFICIENT_COINS. */
  allowNegative?: boolean;
}

export interface CoinResult {
  balance: number;
  /** false when the idempotency key was already used (nothing changed). */
  applied: boolean;
  delta: number;
}

/** CoinTransaction.refType of quick game answer rewards (counted for limits.quickCoinAnswersPerDay). */
export const QUICK_ANSWER_REF = 'quickAnswer';

/** Reasons that count as "earned" for User.totalCoinsEarned (not purchases/refunds/spending). */
const EARNED: ReadonlySet<CoinReason> = new Set<CoinReason>([
  'FIRST_ANSWER_OF_DAY',
  'ANSWER',
  'REWARDED_AD',
  'REFERRAL',
  'STREAK_BONUS',
  'PROMO_CODE',
  'PHOTO_WIN',
  'PREDICTION',
]);

/**
 * Coin ledger (PLAN §7.1). Every change is one CoinTransaction + the cached User.coinBalance, inside the caller's
 * DB transaction, with the user row locked (SELECT … FOR UPDATE). Clients never change coins themselves.
 * After the caller's transaction commits, call `notify` so the app updates its balance live (`coins:updated`).
 */
@Injectable()
export class CoinsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly realtime: RealtimeEmitter,
  ) {}

  async apply(tx: Tx, change: CoinChange): Promise<CoinResult> {
    if (change.idempotencyKey) {
      const done = await tx.coinTransaction.findUnique({
        where: { idempotencyKey: change.idempotencyKey },
        select: { balanceAfter: true },
      });
      if (done) return { balance: done.balanceAfter, applied: false, delta: 0 };
    }
    const [row] = await tx.$queryRaw<{ coinBalance: number }[]>`
      SELECT "coinBalance" FROM "User" WHERE id = ${change.userId}::uuid FOR UPDATE`;
    if (!row) throw conflict('NOT_FOUND', 'User not found');
    const balance = row.coinBalance + change.amount;
    if (change.amount < 0 && balance < 0 && !change.allowNegative) {
      throw conflict('INSUFFICIENT_COINS', `Needs ${-change.amount} coins, has ${row.coinBalance}`);
    }
    await tx.user.update({
      where: { id: change.userId },
      data: {
        coinBalance: balance,
        ...(change.amount > 0 && EARNED.has(change.reason) ? { totalCoinsEarned: { increment: change.amount } } : {}),
      },
    });
    await tx.coinTransaction.create({
      data: {
        userId: change.userId,
        amount: change.amount,
        reason: change.reason,
        refType: change.refType,
        refId: change.refId,
        idempotencyKey: change.idempotencyKey,
        balanceAfter: balance,
      },
    });
    return { balance, applied: true, delta: change.amount };
  }

  /** Standalone change in its own transaction (+ live update). */
  async applyNow(change: CoinChange): Promise<CoinResult> {
    const result = await this.prisma.$transaction((tx) => this.apply(tx, change));
    this.notify(change.userId, result, change.reason);
    return result;
  }

  notify(userId: string, result: CoinResult, reason: string): void {
    if (result.applied && result.delta !== 0) {
      this.realtime.toUser(userId, 'coins:updated', { balance: result.balance, delta: result.delta, reason });
    }
  }

  /**
   * Rewards for a vote (PLAN §7.1, §3.6): every answer +1 (any slot), the first answer of the user's local day +5
   * (only on a question of the day). Premium profile × answerCoinMultiplier. Returns the coins earned.
   * `quickCap` (quick game answers, PLAN §3.7): only that many quick answers per user's local day earn the +1.
   */
  async rewardAnswer(
    tx: Tx,
    a: { userId: string; answerId: string; isDaily: boolean; timezone: string; isPremium: boolean; now?: Date; quickCap?: number },
  ): Promise<{ coins: number; firstOfDay: boolean; result: CoinResult | null }> {
    const { rewards, premium } = await this.config.getPublicConfig();
    const mult = a.isPremium ? premium.answerCoinMultiplier : 1;
    let coins = 0;
    let firstOfDay = false;
    let result: CoinResult | null = null;
    const quick = a.quickCap !== undefined;

    let answerAllowed = rewards.answer > 0;
    if (answerAllowed && quick) {
      // Lock the user first so two quick answers at once can't both slip under the cap.
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${a.userId}::uuid FOR UPDATE`;
      const since = zonedToUtc(localDate(a.timezone, a.now ?? new Date()), '00:00', a.timezone);
      const used = await tx.coinTransaction.count({
        where: { userId: a.userId, reason: 'ANSWER', refType: QUICK_ANSWER_REF, createdAt: { gte: since } },
      });
      answerAllowed = used < (a.quickCap ?? 0);
    }
    if (answerAllowed) {
      result = await this.apply(tx, {
        userId: a.userId,
        amount: rewards.answer * mult,
        reason: 'ANSWER',
        refType: quick ? QUICK_ANSWER_REF : 'answer',
        refId: a.answerId,
        idempotencyKey: `answer:${a.answerId}`,
      });
      if (result.applied) coins += result.delta;
    }
    if (a.isDaily && rewards.firstAnswerOfDay > 0) {
      const day = formatDate(localDate(a.timezone, a.now ?? new Date()));
      const r = await this.apply(tx, {
        userId: a.userId,
        amount: rewards.firstAnswerOfDay * mult,
        reason: 'FIRST_ANSWER_OF_DAY',
        refType: 'answer',
        refId: a.answerId,
        idempotencyKey: `first-answer:${a.userId}:${day}`,
      });
      if (r.applied) {
        coins += r.delta;
        firstOfDay = true;
        result = r;
      }
    }
    return { coins, firstOfDay, result: result ? { ...result, delta: coins, applied: coins > 0 } : null };
  }

  /** Streak milestones: 7 days +streak7, 30 days +streak30 (once per streak run). */
  async rewardStreak(tx: Tx, s: { userId: string; memberId: string; streak: number; forDate: Date }): Promise<CoinResult | null> {
    const { rewards } = await this.config.getPublicConfig();
    const amount = s.streak === 7 ? rewards.streak7 : s.streak === 30 ? rewards.streak30 : 0;
    if (amount <= 0) return null;
    return this.apply(tx, {
      userId: s.userId,
      amount,
      reason: 'STREAK_BONUS',
      refType: 'groupMember',
      refId: s.memberId,
      idempotencyKey: `streak:${s.memberId}:${s.streak}:${formatDate(s.forDate)}`,
    });
  }

  /** Coin transactions of today (user's local day) for a reason — daily limits like rewarded ads. */
  async countToday(userId: string, reason: CoinReason, timezone: string, now = new Date()): Promise<number> {
    const since = zonedToUtc(localDate(timezone, now), '00:00', timezone);
    return this.prisma.coinTransaction.count({ where: { userId, reason, createdAt: { gte: since } } });
  }
}
