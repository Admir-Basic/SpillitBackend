import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type AgeRating, type QuestionSource, type QuestionTemplate, type QuestionType } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { PushQueue } from '../push/push.queue.js';
import { RealtimeEmitter } from '../realtime/realtime.emitter.js';
import { isQuestionDay, localDate, nextQuestionDate, zonedToUtc } from '../common/time.js';
import type { I18nText } from '../common/i18n.js';
import { PhotoChallengeService } from '../photo/photo-challenge.service.js';
import { PLAYABLE_TYPES, pickWeighted, renderQuestion, type RenderMember, type TemplateOption } from './render.js';
import { allowedTones, toneWeight, type QuestionTone } from './tone.js';

export const DAILY_PACK_SLUG = 'daily';
export const DAILY_SLOT = 'DAILY';
/** Premium group extra question(s) of the day: BONUS:1, BONUS:2 … (PLAN §7.3). */
export const bonusSlotKey = (n: number) => `BONUS:${n}`;
export const packSlotKey = (groupPackId: string, n: number) => `PACK:${groupPackId}:${n}`;

type Tx = Prisma.TransactionClient;

/**
 * Fills a group's question slots for its current local day (PLAN §3.6, §9.3):
 * closes earlier questions, creates the question of the day + one question per active GroupPack,
 * then sends ONE summary push. Runs once per local day (`Group.lastDispatchedDate`, row lock) and is
 * idempotent thanks to @@unique([groupId, forDate, slotKey]).
 * - `Group.questionDays = WEEKDAYS`: nothing happens on Sat/Sun, so Friday's questions stay open until Monday.
 * - The base pack gives each group `limits.dailyPackQuestions` questions of the day (picked from the larger pool).
 * Used by the worker (every minute) and by the API (first question when a group becomes active).
 */
@Injectable()
export class DispatchService {
  private readonly logger = new Logger(DispatchService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly push: PushQueue,
    private readonly realtime: RealtimeEmitter,
    private readonly photos: PhotoChallengeService,
  ) {}

  /** Active groups whose dailyTime has passed today (in their timezone), on a question day, not yet dispatched today. */
  async findDueGroupIds(limit = 500): Promise<string[]> {
    const { limits } = await this.config.getPublicConfig();
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT g.id
      FROM "Group" g
      WHERE g."deletedAt" IS NULL
        AND g."memberCount" >= ${limits.minActiveMembers}
        AND (now() AT TIME ZONE g.timezone)::time >= g."dailyTime"::time
        AND (g."questionDays" = 'EVERY_DAY' OR EXTRACT(ISODOW FROM (now() AT TIME ZONE g.timezone)) < 6)
        AND (g."lastDispatchedDate" IS NULL OR g."lastDispatchedDate" < (now() AT TIME ZONE g.timezone)::date)
      ORDER BY g."dailyTime"
      LIMIT ${limit}`;
    return rows.map((r) => r.id);
  }

  async dispatchDue(): Promise<number> {
    const ids = await this.findDueGroupIds();
    let created = 0;
    for (const id of ids) {
      try {
        created += await this.dispatchGroup(id);
      } catch (err) {
        this.logger.error(`dispatch failed for group ${id}: ${(err as Error).message}`);
      }
    }
    return created;
  }

  /**
   * Returns how many questions were created (0 if today's slots already exist).
   * `firstQuestion`: the group just became active — play right away, even on a weekend for WEEKDAYS groups.
   */
  async dispatchGroup(groupId: string, now: Date = new Date(), opts: { firstQuestion?: boolean } = {}): Promise<number> {
    const { limits, premium, features } = await this.config.getPublicConfig();
    let result: { created: number; groupName: string; notifyUserIds: string[]; forDate: Date | null };
    try {
      result = await this.prisma.$transaction((tx) =>
        this.fillSlots(tx, groupId, now, {
          minActive: limits.minActiveMembers,
          dailyPackQuestions: limits.dailyPackQuestions,
          groupBonusQuestions: premium.groupBonusQuestions,
          firstQuestion: opts.firstQuestion ?? false,
          groupTone: features.groupTone,
        }),
      );
    } catch (e) {
      // Another dispatcher filled the same slot concurrently.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return 0;
      throw e;
    }

    if (result.created > 0 && result.forDate) {
      const fresh = await this.prisma.groupQuestion.findMany({
        where: { groupId, forDate: result.forDate, status: 'WAITING' },
        select: { id: true, slotKey: true, source: true, groupPackId: true },
      });
      this.realtime.toGroup(groupId, 'question:waiting', {
        groupId,
        questions: fresh.map((q) => ({
          questionId: q.id,
          slotKey: q.slotKey,
          kind: q.source === 'PACK' ? 'PACK' : q.source === 'CUSTOM' || q.source === 'AI' ? 'CUSTOM' : 'DAILY',
          ...(q.groupPackId ? { groupPackId: q.groupPackId } : {}),
        })),
      });
      await this.push.enqueue({
        kind: 'questionsWaiting',
        userIds: result.notifyUserIds,
        vars: { group: result.groupName, count: result.created },
        data: { type: 'questions', groupId },
      });
    }
    // The weekly photo challenge arrives with the day's questions (PLAN §3.13); never fails the dispatch.
    if (result.forDate) await this.photos.onDispatched(groupId, result.forDate);
    return result.created;
  }

  private async fillSlots(
    tx: Tx,
    groupId: string,
    now: Date,
    opts: { minActive: number; dailyPackQuestions: number; groupBonusQuestions: number; firstQuestion: boolean; groupTone: boolean },
  ) {
    const none = { created: 0, groupName: '', notifyUserIds: [] as string[], forDate: null };
    // Serialise concurrent dispatchers (worker + first-question dispatch from the API).
    await tx.$queryRaw`SELECT id FROM "Group" WHERE id = ${groupId}::uuid FOR UPDATE`;
    const group = await tx.group.findUnique({
      where: { id: groupId },
      include: {
        members: { where: { leftAt: null }, select: { userId: true, nickname: true, notifyDaily: true } },
      },
    });
    if (!group || group.deletedAt || group.members.length < opts.minActive) return none;

    const forDate = localDate(group.timezone, now);
    if (group.lastDispatchedDate && group.lastDispatchedDate.getTime() >= forDate.getTime()) return none;
    if (!opts.firstQuestion && !isQuestionDay(forDate, group.questionDays)) return none;
    const existing = await tx.groupQuestion.findUnique({
      where: { groupId_forDate_slotKey: { groupId, forDate, slotKey: DAILY_SLOT } },
      select: { id: true },
    });
    await tx.group.update({ where: { id: groupId }, data: { lastDispatchedDate: forDate } });
    if (existing) return none;

    // Streak (PLAN §3.3): whoever didn't answer the question of the day that is closing now loses the streak.
    const closingDaily = await tx.groupQuestion.findFirst({
      where: { groupId, slotKey: DAILY_SLOT, status: { not: 'CLOSED' }, forDate: { lt: forDate } },
      orderBy: { forDate: 'desc' },
      select: { forDate: true },
    });
    if (closingDaily) {
      // The lost streak is kept for a while so it can be bought back ("Spasi streak", PLAN §7.1).
      await tx.$executeRaw`
        UPDATE "GroupMember"
        SET "lostStreak" = "streak", "lostStreakDate" = ${closingDaily.forDate}::date, "lostStreakAt" = ${now}, "streak" = 0
        WHERE "groupId" = ${groupId}::uuid AND "leftAt" IS NULL AND "streak" > 0
          AND ("lastAnsweredDate" IS NULL OR "lastAnsweredDate" < ${closingDaily.forDate}::date)`;
    }

    // Yesterday's questions (all slots) close and move to history. Quick game questions follow their game (PLAN §3.7).
    await tx.groupQuestion.updateMany({
      where: { groupId, status: { not: 'CLOSED' }, forDate: { lt: forDate }, source: { not: 'QUICK' } },
      data: { status: 'CLOSED', closedAt: now },
    });

    const members: RenderMember[] = group.members.map((m) => ({ userId: m.userId, nickname: m.nickname }));
    const ageRatings: AgeRating[] = group.allowAdult ? ['ALL', 'AGE_16', 'AGE_18'] : ['ALL', 'AGE_16'];
    // Open until the next question day's dailyTime (Friday → Monday for WEEKDAYS groups).
    const closesAt = zonedToUtc(nextQuestionDate(forDate, group.questionDays), group.dailyTime, group.timezone);
    let created = 0;
    // Group tone (PLAN §5.4) filters only the free daily pool: question of the day (pinned too) and BONUS slots.
    const tone = { group: group.tone, featureOn: opts.groupTone };
    const tones = allowedTones(tone.group, tone.featureOn);

    // Slot 1 — question of the day (a pinned question for this date wins; pinned ones don't use up the base pack).
    const pinned = await tx.questionTemplate.findFirst({
      where: {
        pinnedFor: forDate,
        isActive: true,
        type: { in: await this.playableTypes() },
        minMembers: { lte: members.length },
        ageRating: { in: ageRatings },
        ...(tones ? { tone: { in: tones } } : {}),
      },
    });
    const dailyPack = await tx.pack.findUnique({ where: { slug: DAILY_PACK_SLUG }, select: { id: true } });
    const dailyUsed = await tx.groupQuestion.count({ where: { groupId, source: 'DAILY', slotKey: DAILY_SLOT } });
    const dailyTemplate =
      pinned ??
      (dailyPack && dailyUsed < opts.dailyPackQuestions
        ? await this.pickTemplate(tx, dailyPack.id, groupId, members.length, ageRatings, tone)
        : null);
    if (dailyTemplate) {
      await this.createQuestion(tx, {
        groupId,
        forDate,
        closesAt,
        slotKey: DAILY_SLOT,
        source: pinned ? 'PINNED' : 'DAILY',
        template: dailyTemplate,
        members,
        groupPackId: null,
      });
      created++;
    } else if (dailyUsed < opts.dailyPackQuestions) {
      this.logger.warn(`No playable daily template for group ${groupId}`);
    }

    // Premium group: bonus question(s) from the base pool (not counted in the free base pack).
    if (group.isPremium && dailyPack) {
      for (let n = 1; n <= opts.groupBonusQuestions; n++) {
        const template = await this.pickTemplate(tx, dailyPack.id, groupId, members.length, ageRatings, tone);
        if (!template) break;
        await this.createQuestion(tx, {
          groupId,
          forDate,
          closesAt,
          slotKey: bonusSlotKey(n),
          source: 'DAILY',
          template,
          members,
          groupPackId: null,
        });
        created++;
      }
    }

    // One slot per active pack, oldest unlock first (filled by Faza 3 unlocks). QUICK packs never get a daily slot.
    const groupPacks = await tx.groupPack.findMany({
      where: { groupId, remainingQuestions: { gt: 0 }, pack: { mode: 'DAILY' } },
      include: { pack: { select: { dailyQuota: true, minMembers: true, isActive: true } } },
      orderBy: { boughtAt: 'asc' },
    });
    for (const gp of groupPacks) {
      if (gp.pack.minMembers > members.length) continue;
      created += await this.fillPackSlot(tx, gp, { groupId, forDate, closesAt, members, ageRatings });
    }

    return {
      created,
      groupName: group.name,
      notifyUserIds: group.members.filter((m) => m.notifyDaily).map((m) => m.userId),
      forDate,
    };
  }

  /**
   * Creates up to `dailyQuota` questions for one GroupPack on `forDate` (minus any it already has that day — a pack
   * unlocked earlier the same day already opened its first question). Used by pack unlocks (first question right away).
   */
  async fillPackSlot(
    tx: Tx,
    gp: { id: string; packId: string; remainingQuestions: number; pack: { dailyQuota: number } },
    ctx: { groupId: string; forDate: Date; closesAt: Date; members: RenderMember[]; ageRatings: AgeRating[] },
  ): Promise<number> {
    let created = 0;
    const already = await tx.groupQuestion.count({ where: { groupPackId: gp.id, forDate: ctx.forDate } });
    const count = Math.min(gp.pack.dailyQuota - already, gp.remainingQuestions);
    for (let n = already + 1; n <= already + count; n++) {
      const template = await this.pickTemplate(tx, gp.packId, ctx.groupId, ctx.members.length, ctx.ageRatings);
      if (!template) break;
      await this.createQuestion(tx, {
        ...ctx,
        slotKey: packSlotKey(gp.id, n),
        source: 'PACK',
        template,
        groupPackId: gp.id,
      });
      created++;
    }
    if (created > 0) {
      await tx.groupPack.update({ where: { id: gp.id }, data: { remainingQuestions: { decrement: created } } });
    }
    return created;
  }

  /** Group-local "now" for creating a question outside the dispatcher (pack unlock, own question). */
  async questionContext(tx: Tx, groupId: string, now: Date = new Date()) {
    const group = await tx.group.findUniqueOrThrow({
      where: { id: groupId },
      include: { members: { where: { leftAt: null }, select: { userId: true, nickname: true, notifyDaily: true } } },
    });
    const forDate = localDate(group.timezone, now);
    return {
      group,
      forDate,
      // Same closing rule as the dispatcher: the next question day's dailyTime after forDate.
      closesAt: zonedToUtc(nextQuestionDate(forDate, group.questionDays), group.dailyTime, group.timezone),
      members: group.members.map((m): RenderMember => ({ userId: m.userId, nickname: m.nickname })),
      ageRatings: (group.allowAdult ? ['ALL', 'AGE_16', 'AGE_18'] : ['ALL', 'AGE_16']) as AgeRating[],
    };
  }

  /** A pack was just unlocked: open its first question today (PLAN §3.6). Returns the new question id. */
  async openPackNow(tx: Tx, groupPackId: string, now: Date = new Date()): Promise<string | null> {
    const gp = await tx.groupPack.findUniqueOrThrow({
      where: { id: groupPackId },
      include: { pack: { select: { dailyQuota: true, minMembers: true, mode: true } } },
    });
    if (gp.pack.mode === 'QUICK') return null;
    const ctx = await this.questionContext(tx, gp.groupId, now);
    if (ctx.members.length < gp.pack.minMembers) return null;
    const created = await this.fillPackSlot(tx, gp, {
      groupId: gp.groupId,
      forDate: ctx.forDate,
      closesAt: ctx.closesAt,
      members: ctx.members,
      ageRatings: ctx.ageRatings,
    });
    if (created === 0) return null;
    const q = await tx.groupQuestion.findFirst({
      where: { groupPackId, forDate: ctx.forDate },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    return q?.id ?? null;
  }

  /** Template types that may be dispatched now: WRITE (PLAN §3.14) only while `features.writeAnswers` is on. */
  private async playableTypes(): Promise<QuestionType[]> {
    const { features } = await this.config.getPublicConfig();
    return features.writeAnswers === false ? PLAYABLE_TYPES.filter((t) => t !== 'WRITE') : [...PLAYABLE_TYPES];
  }

  /**
   * Templates the group hasn't had yet; when the pool is used up, the cycle restarts (PLAN §5.1).
   * `tone` (daily pool only, PLAN §5.4): keeps to the tones the group allows — also when repeating, a MILD group is
   * never widened to spicier questions — and a SPICY group gets SPICY templates twice as often.
   */
  private async pickTemplate(
    tx: Tx,
    packId: string,
    groupId: string,
    memberCount: number,
    ageRatings: AgeRating[],
    tone?: { group: QuestionTone; featureOn: boolean },
  ) {
    const tones = tone ? allowedTones(tone.group, tone.featureOn) : null;
    const where: Prisma.QuestionTemplateWhereInput = {
      packId,
      isActive: true,
      type: { in: await this.playableTypes() },
      minMembers: { lte: memberCount },
      ageRating: { in: ageRatings },
      ...(tones ? { tone: { in: tones } } : {}),
    };
    // Quick game replays don't count as "had" — re-buying a pack still prefers questions not played as a daily slot.
    const fresh = await tx.questionTemplate.findMany({
      where: { ...where, questions: { none: { groupId, source: { not: 'QUICK' } } } },
    });
    return pickWeighted(
      fresh.length ? fresh : await tx.questionTemplate.findMany({ where }),
      Math.random,
      tone ? (t) => toneWeight(t.tone, tone.group, tone.featureOn) : undefined,
    );
  }

  /**
   * Quick game question (PLAN §3.7): rendered with the given members, OPEN right away (no reveal step), no closesAt —
   * the game closes it (everyone voted / admin reveal / game end). Returns the new question id.
   */
  async createQuickQuestion(
    tx: Tx,
    q: {
      groupId: string;
      forDate: Date;
      slotKey: string;
      template: QuestionTemplate;
      members: RenderMember[];
      quickGameId: string;
      hostId: string;
      now: Date;
      /** Hot seat (PLAN §3.8): `{X}` is always this member and the question is never anonymous. */
      hotSeat?: RenderMember;
    },
  ): Promise<string> {
    return this.createQuestion(tx, {
      groupId: q.groupId,
      forDate: q.forDate,
      closesAt: null,
      slotKey: q.slotKey,
      source: 'QUICK',
      template: q.template,
      members: q.members,
      groupPackId: null,
      quick: { gameId: q.quickGameId, hostId: q.hostId, now: q.now, hotSeat: q.hotSeat },
    });
  }

  private async createQuestion(
    tx: Tx,
    q: {
      groupId: string;
      forDate: Date;
      closesAt: Date | null;
      slotKey: string;
      source: QuestionSource;
      template: QuestionTemplate;
      members: RenderMember[];
      groupPackId: string | null;
      quick?: { gameId: string; hostId: string; now: Date; hotSeat?: RenderMember };
    },
  ): Promise<string> {
    const rendered = renderQuestion(
      {
        type: q.template.type,
        text: q.template.text as I18nText,
        options: (q.template.options as TemplateOption[] | null) ?? null,
      },
      q.members,
      Math.random,
      { forcedX: q.quick?.hotSeat },
    );
    const created = await tx.groupQuestion.create({
      data: {
        groupId: q.groupId,
        templateId: q.template.id,
        groupPackId: q.groupPackId,
        source: q.source,
        slotKey: q.slotKey,
        forDate: q.forDate,
        status: q.quick ? 'OPEN' : 'WAITING',
        type: q.template.type,
        renderedText: rendered.text,
        options: rendered.options as unknown as Prisma.InputJsonValue,
        isAnonymous: q.quick?.hotSeat ? false : q.template.isAnonymous,
        closesAt: q.closesAt,
        ...(q.quick
          ? {
              quickGameId: q.quick.gameId,
              revealedById: q.quick.hostId,
              revealedAt: q.quick.now,
              openedAt: q.quick.now,
              createdAt: q.quick.now,
            }
          : {}),
      },
      select: { id: true },
    });
    await tx.questionTemplate.update({ where: { id: q.template.id }, data: { timesUsed: { increment: 1 } } });
    return created.id;
  }
}
