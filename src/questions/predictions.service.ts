import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { CoinsService, type CoinResult } from '../economy/coins.service.js';
import { addDays } from '../common/time.js';
import type { StoredOption } from './render.js';
import { scorePredictions } from './predictions.js';

/** Closed questions older than this are never scored (a worker that was down for longer does not pay out late). */
export const PREDICTION_SETTLE_WINDOW_DAYS = 7;
/** Questions scored per run (the job runs every minute). */
const BATCH = 200;

/**
 * "Pogodi ishod" (PLAN §3.9): scores the predictions of CLOSED questions and pays `rewards.predictionHit` per hit.
 * Run by the worker every minute, right after the dispatcher (which is what closes questions).
 * Quick game questions never take predictions and are never touched here.
 */
@Injectable()
export class PredictionsService {
  private readonly logger = new Logger(PredictionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly coins: CoinsService,
  ) {}

  /**
   * Settles every due question: CLOSED, not quick game, not settled yet, closed within the last 7 days.
   * Returns how many questions with predictions were scored (void ones included). `groupId` limits the run (tests).
   * Predictions that were accepted are always honoured, also when `features.predictions` was switched off meanwhile.
   */
  async settleDue(now: Date = new Date(), groupId?: string): Promise<number> {
    const due = {
      groupId,
      status: 'CLOSED' as const,
      source: { not: 'QUICK' as const },
      predictionsSettledAt: null,
      closedAt: { gte: addDays(now, -PREDICTION_SETTLE_WINDOW_DAYS) },
    };
    // Nothing to score (most questions): one bulk update.
    await this.prisma.groupQuestion.updateMany({
      where: { ...due, answers: { none: { prediction: { not: null } } } },
      data: { predictionsSettledAt: now },
    });

    const rows = await this.prisma.groupQuestion.findMany({
      where: due,
      orderBy: { closedAt: 'asc' },
      take: BATCH,
      select: { id: true },
    });
    if (rows.length === 0) return 0;

    const { rewards, limits } = await this.config.getPublicConfig();
    let settled = 0;
    for (const { id } of rows) {
      try {
        const paid = await this.settleOne(id, now, limits.anonymousResultsMinVotes, rewards.predictionHit);
        if (!paid) continue;
        settled++;
        for (const p of paid) this.coins.notify(p.userId, p.result, 'PREDICTION');
      } catch (err) {
        this.logger.warn(`settling predictions of question ${id} failed: ${(err as Error).message}`);
      }
    }
    return settled;
  }

  /** One question in one transaction, serialised on the question row. Null = someone else settled it meanwhile. */
  private async settleOne(
    questionId: string,
    now: Date,
    anonymousMinVotes: number,
    reward: number,
  ): Promise<{ userId: string; result: CoinResult }[] | null> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "GroupQuestion"
        WHERE id = ${questionId}::uuid AND status = 'CLOSED' AND "predictionsSettledAt" IS NULL
        FOR UPDATE`;
      if (locked.length === 0) return null;

      const q = await tx.groupQuestion.findUniqueOrThrow({
        where: { id: questionId },
        select: {
          type: true,
          isAnonymous: true,
          options: true,
          answers: { select: { id: true, userId: true, choice: true, prediction: true } },
        },
      });
      const score = scorePredictions(
        { type: q.type, isAnonymous: q.isAnonymous, options: (Array.isArray(q.options) ? q.options : []) as unknown as StoredOption[] },
        q.answers.map((a) => ({ ...a, choice: Array.isArray(a.choice) ? (a.choice as string[]) : [] })),
        anonymousMinVotes,
      );

      const paid: { userId: string; result: CoinResult }[] = [];
      // Void (no votes / hidden anonymous aggregate): predictionCorrect stays null, nobody is paid.
      if (!score.void) {
        if (score.hits.length > 0) {
          await tx.answer.updateMany({ where: { id: { in: score.hits.map((h) => h.answerId) } }, data: { predictionCorrect: true } });
        }
        if (score.misses.length > 0) {
          await tx.answer.updateMany({ where: { id: { in: score.misses } }, data: { predictionCorrect: false } });
        }
        if (reward > 0) {
          // Users are locked in a stable order so two settlements can never deadlock on each other.
          for (const hit of [...score.hits].sort((a, b) => a.userId.localeCompare(b.userId))) {
            const result = await this.coins.apply(tx, {
              userId: hit.userId,
              amount: reward,
              reason: 'PREDICTION',
              refType: 'answer',
              refId: hit.answerId,
              idempotencyKey: `prediction:${hit.answerId}`,
            });
            paid.push({ userId: hit.userId, result });
          }
        }
      }
      await tx.groupQuestion.update({ where: { id: questionId }, data: { predictionsSettledAt: now } });
      return paid;
    });
  }
}
