import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { PushQueue } from '../push/push.queue.js';
import { RealtimeEmitter } from '../realtime/realtime.emitter.js';
import { StorageService } from '../storage/storage.service.js';
import { pickText } from '../common/i18n.js';
import { nextQuestionDate, zonedToUtc, type QuestionDays } from '../common/time.js';
import { isPhotoChallengeDay, pickPrompt } from './photo.logic.js';

type Tx = Prisma.TransactionClient;
/** Work to run after the DB transaction committed (file deletes, socket events). */
export type AfterCommit = () => void | Promise<void>;

const DAY_MS = 86_400_000;
const PURGE_BATCH = 200;

/**
 * Photo challenge lifecycle (PLAN §3.13) shared by the API, the worker and the dashboard: creation after the daily
 * dispatch, removing photos (moderation, account deletion, group deletion, retention) and the helpers every write
 * uses (row lock on the challenge, counters, `photo:updated`). Voting / uploading is PhotoService, closing is
 * PhotoCloseService.
 */
@Injectable()
export class PhotoChallengeService {
  private readonly logger = new Logger(PhotoChallengeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly push: PushQueue,
    private readonly realtime: RealtimeEmitter,
    private readonly storage: StorageService,
  ) {}

  // ───────────── Creation ─────────────

  /** Called by the dispatcher once a group's slots were filled for `forDate`. Never throws — questions come first. */
  async onDispatched(groupId: string, forDate: Date): Promise<void> {
    try {
      await this.createIfDue(groupId, forDate);
    } catch (err) {
      this.logger.error(`photo challenge failed for group ${groupId}: ${(err as Error).message}`);
    }
  }

  /** Creates the challenge when the feature is on and `forDate` is the group's photo day. Returns its id. */
  async createIfDue(groupId: string, forDate: Date): Promise<string | null> {
    const { limits, features } = await this.config.getPublicConfig();
    if (features.photoChallenge === false) return null;
    const group = await this.prisma.group.findUnique({ where: { id: groupId }, select: { questionDays: true } });
    if (!group || !isPhotoChallengeDay(forDate, group.questionDays, limits.photoChallengeWeekday)) return null;
    return this.create(groupId, forDate);
  }

  /**
   * One challenge per group and local day (@@unique([groupId, forDate]) → a second call returns null). Prompt: random
   * among those the group has not had, then the least recently used. Closes when that day's questions close.
   * Then one push to members with daily notifications + `photo:updated`.
   */
  async create(groupId: string, forDate: Date): Promise<string | null> {
    const group = await this.prisma.group.findUnique({
      where: { id: groupId },
      select: { name: true, timezone: true, dailyTime: true, questionDays: true, deletedAt: true },
    });
    if (!group || group.deletedAt) return null;
    const [prompts, history] = await Promise.all([
      this.prisma.photoPrompt.findMany({ where: { isActive: true }, select: { key: true, text: true } }),
      this.prisma.photoChallenge.findMany({ where: { groupId }, select: { promptKey: true, forDate: true } }),
    ]);
    if (history.some((h) => h.forDate.getTime() === forDate.getTime())) return null;
    const prompt = pickPrompt(prompts, history);
    if (!prompt) {
      this.logger.warn(`No active photo prompt — group ${groupId} gets no photo challenge`);
      return null;
    }

    let challengeId: string;
    try {
      const created = await this.prisma.photoChallenge.create({
        data: {
          groupId,
          forDate,
          promptKey: prompt.key,
          prompt: prompt.text as Prisma.InputJsonValue,
          // Same rule as the day's questions: the next question day's dailyTime.
          closesAt: zonedToUtc(nextQuestionDate(forDate, group.questionDays), group.dailyTime, group.timezone),
        },
        select: { id: true },
      });
      challengeId = created.id;
    } catch (e) {
      // Created concurrently (worker + first-question dispatch from the API).
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return null;
      throw e;
    }

    this.emitUpdated(groupId, challengeId);
    const members = await this.prisma.groupMember.findMany({
      where: { groupId, leftAt: null, notifyDaily: true },
      select: { userId: true },
    });
    await this.push.enqueue({
      kind: 'photoChallenge',
      userIds: members.map((m) => m.userId),
      vars: { group: group.name, text: pickText(prompt.text, 'en'), textByLocale: localeMap(prompt.text) },
      data: { type: 'photo', groupId, challengeId },
    });
    return challengeId;
  }

  /**
   * The group's dailyTime / questionDays changed: an open challenge keeps closing with that day's questions
   * (a closing time that is now in the past is picked up by the worker within a minute).
   */
  async rescheduleOpenTx(
    tx: Tx,
    group: { id: string; timezone: string; dailyTime: string; questionDays: QuestionDays },
  ): Promise<void> {
    const open = await tx.photoChallenge.findMany({
      where: { groupId: group.id, status: 'OPEN' },
      select: { id: true, forDate: true, closesAt: true },
    });
    for (const c of open) {
      const closesAt = zonedToUtc(nextQuestionDate(c.forDate, group.questionDays), group.dailyTime, group.timezone);
      if (closesAt.getTime() === c.closesAt.getTime()) continue;
      await tx.photoChallenge.updateMany({ where: { id: c.id, status: 'OPEN' }, data: { closesAt } });
    }
  }

  // ───────────── Shared write helpers ─────────────

  /** Every write to a challenge (photo, vote, close, moderation) starts here, so counters never race. */
  async lock(tx: Tx, challengeId: string): Promise<{ id: string; groupId: string; status: 'OPEN' | 'CLOSED'; closesAt: Date } | null> {
    const [row] = await tx.$queryRaw<{ id: string; groupId: string; status: 'OPEN' | 'CLOSED'; closesAt: Date }[]>`
      SELECT id, "groupId", status::text AS status, "closesAt" FROM "PhotoChallenge" WHERE id = ${challengeId}::uuid FOR UPDATE`;
    return row ?? null;
  }

  /** Rebuilds `votesCount` / `submissionsCount` from the rows. Call under `lock`, after changing photos or votes. */
  async recount(tx: Tx, challengeId: string): Promise<void> {
    await tx.$executeRaw`
      UPDATE "PhotoSubmission" s
      SET "votesCount" = (SELECT count(*)::int FROM "PhotoVote" v WHERE v."submissionId" = s.id)
      WHERE s."challengeId" = ${challengeId}::uuid`;
    await tx.$executeRaw`
      UPDATE "PhotoChallenge" c
      SET "submissionsCount" = (
        SELECT count(*)::int FROM "PhotoSubmission" s WHERE s."challengeId" = c.id AND s."removedAt" IS NULL)
      WHERE c.id = ${challengeId}::uuid`;
  }

  /** Aggregate-only signal: clients refetch the challenge. */
  emitUpdated(groupId: string, challengeId: string): void {
    this.realtime.toGroup(groupId, 'photo:updated', { groupId, challengeId });
  }

  // ───────────── Removal ─────────────

  /**
   * Moderation (dashboard): hides the photo (`removedAt`), drops its votes and — while the challenge is open — the
   * uploader's own vote; a removed photo can't stay the winner. The file is deleted after commit.
   * Returns null when the photo doesn't exist; `removed: false` when it was already removed.
   */
  async removeSubmissionTx(
    tx: Tx,
    submissionId: string,
  ): Promise<{ removed: boolean; userId: string; groupId: string; challengeId: string; effects: AfterCommit[] } | null> {
    const found = await tx.photoSubmission.findUnique({ where: { id: submissionId }, select: { challengeId: true } });
    if (!found) return null;
    const challenge = await this.lock(tx, found.challengeId);
    const sub = await tx.photoSubmission.findUnique({ where: { id: submissionId } });
    if (!challenge || !sub) return null;
    const base = { userId: sub.userId, groupId: challenge.groupId, challengeId: challenge.id };
    if (sub.removedAt) return { ...base, removed: false, effects: [] };

    await tx.photoSubmission.update({ where: { id: sub.id }, data: { removedAt: new Date() } });
    await tx.photoVote.deleteMany({ where: { submissionId: sub.id } });
    if (challenge.status === 'OPEN') {
      await tx.photoVote.deleteMany({ where: { challengeId: challenge.id, userId: sub.userId } });
    }
    await tx.photoChallenge.updateMany({
      where: { id: challenge.id, winnerSubmissionId: sub.id },
      data: { winnerSubmissionId: null },
    });
    await this.recount(tx, challenge.id);
    return {
      ...base,
      removed: true,
      effects: [() => this.storage.deleteByUrl(sub.imageUrl), () => this.emitUpdated(challenge.groupId, challenge.id)],
    };
  }

  /**
   * Account deletion: all photos of the user go (rows now, files after commit) with the votes they received; the
   * user's own votes in open challenges are withdrawn. Closed challenges keep their other results.
   */
  async removeUserPhotosTx(tx: Tx, userId: string): Promise<AfterCommit[]> {
    const subs = await tx.photoSubmission.findMany({
      where: { userId },
      select: { id: true, imageUrl: true, removedAt: true, challengeId: true, challenge: { select: { groupId: true } } },
    });
    const openVotes = await tx.photoVote.findMany({
      where: { userId, challenge: { status: 'OPEN' } },
      select: { challengeId: true, challenge: { select: { groupId: true } } },
    });
    if (subs.length === 0 && openVotes.length === 0) return [];

    const groupOf = new Map<string, string>();
    for (const r of [...subs, ...openVotes]) groupOf.set(r.challengeId, r.challenge.groupId);
    // Fixed order, so two deletions touching the same challenges can't deadlock each other.
    const challengeIds = [...groupOf.keys()].sort();
    for (const id of challengeIds) await this.lock(tx, id);

    await tx.photoVote.deleteMany({ where: { userId, challenge: { status: 'OPEN' } } });
    if (subs.length > 0) {
      const ids = subs.map((s) => s.id);
      await tx.photoChallenge.updateMany({ where: { winnerSubmissionId: { in: ids } }, data: { winnerSubmissionId: null } });
      // Votes for these photos go with them (FK cascade).
      await tx.photoSubmission.deleteMany({ where: { id: { in: ids } } });
    }
    for (const id of challengeIds) await this.recount(tx, id);

    return [
      ...subs.filter((s) => !s.removedAt).map((s) => () => this.storage.deleteByUrl(s.imageUrl)),
      ...challengeIds.map((id) => () => this.emitUpdated(groupOf.get(id)!, id)),
    ];
  }

  /** Group deletion (best effort, never throws): the group's photo files and submission rows. */
  async deleteGroupPhotos(groupId: string): Promise<void> {
    try {
      await this.purge({ challenge: { groupId } });
    } catch (err) {
      this.logger.warn(`Could not delete photos of group ${groupId}: ${(err as Error).message}`);
    }
  }

  /**
   * Worker (hourly): photos of challenges closed more than `limits.photoRetentionDays` ago, and whatever is left of
   * deleted groups (account deletion / dashboard can delete a group without going through the app's route).
   * Files + submission rows (with their votes) go; the challenge row stays. Returns how many photos were deleted.
   */
  async cleanup(now: Date = new Date()): Promise<number> {
    const { limits } = await this.config.getPublicConfig();
    const cutoff = new Date(now.getTime() - Math.max(1, limits.photoRetentionDays) * DAY_MS);
    return this.purge({
      OR: [
        { challenge: { status: 'CLOSED', closedAt: { lt: cutoff } } },
        { challenge: { group: { deletedAt: { not: null } } } },
      ],
    });
  }

  /** Deletes files, then the rows whose file is gone (a failed delete keeps its row for the next run). */
  private async purge(where: Prisma.PhotoSubmissionWhereInput): Promise<number> {
    let deleted = 0;
    const failed: string[] = [];
    for (let round = 0; round < 50; round++) {
      const batch = await this.prisma.photoSubmission.findMany({
        where: { AND: [where, { id: { notIn: failed } }] },
        select: { id: true, imageUrl: true, removedAt: true },
        orderBy: { id: 'asc' },
        take: PURGE_BATCH,
      });
      if (batch.length === 0) break;
      const gone: string[] = [];
      for (const s of batch) {
        // A photo removed by moderation has no file anymore.
        if (s.removedAt || (await this.storage.removeByUrl(s.imageUrl))) gone.push(s.id);
        else failed.push(s.id);
      }
      if (gone.length > 0) {
        deleted += (await this.prisma.photoSubmission.deleteMany({ where: { id: { in: gone } } })).count;
      }
    }
    return deleted;
  }
}

/** { en, bs, … } with only non-empty strings — per-recipient push text. */
function localeMap(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) if (typeof v === 'string' && v) out[k] = v;
  }
  return out;
}
