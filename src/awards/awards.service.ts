import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type WeeklyAward } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { PushQueue } from '../push/push.queue.js';
import { RealtimeEmitter } from '../realtime/realtime.emitter.js';
import { notFound } from '../common/errors.js';
import { addDays, dailyTimePassed, formatDate, localDate, zonedToUtc } from '../common/time.js';
import type { RecapMember } from '../recaps/recaps.schemas.js';
import type { StoredOption } from '../questions/render.js';
import {
  AWARD_KEYS,
  computeWeeklyAwards,
  dueWeekStart,
  WEEKLY_MIN_QUESTIONS,
  type StoredAward,
  type WeeklyAwardsData,
} from './awards.stats.js';
import { computeRivalries, RIVALRY_KEYS, type StoredPairAward } from './rivalry.stats.js';
import type { WeeklyAwards, WeeklyAwardsBrief, WeeklyAwardsList } from './awards.schemas.js';

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/** How many past weeks the app lists. */
export const AWARDS_LIST_LIMIT = 12;
/** runDue only looks at groups with activity in roughly the last week (answers bump Group.lastActivityAt). */
const ACTIVE_WITHIN_DAYS = 9;

export interface GeneratedAwards {
  award: WeeklyAward;
  /** false = it already existed (unique groupId + weekStart) and nothing changed. */
  created: boolean;
}

export interface GenerateOptions {
  /** Admin "generate now": recompute an existing row in place. */
  replace?: boolean;
  /** Scheduled run: an existing row created before this instant is an admin preview → recompute it once. */
  staleBefore?: Date;
  /** Minimum number of answered questions (default WEEKLY_MIN_QUESTIONS). */
  minQuestions?: number;
  /** The awards hour (limits.weeklyAwardsHour) — bounds the photo challenge window. */
  awardsHour: number;
  now?: Date;
}

const awardsTime = (hour: number) => `${String(Math.min(23, Math.max(0, Math.trunc(hour)))).padStart(2, '0')}:00`;

/** Instant at which the awards of the week starting on `weekStart` are due: its Sunday at the awards hour, group-local. */
export function awardsDueAt(weekStart: Date, awardsHour: number, timezone: string): Date {
  return zonedToUtc(addDays(weekStart, 6), awardsTime(awardsHour), timezone);
}

/** Weekly awards (PLAN §3.10): generation (worker every hour + admin "now"), push + socket, and the members' read API. */
@Injectable()
export class AwardsService {
  private readonly logger = new Logger(AwardsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly push: PushQueue,
    private readonly realtime: RealtimeEmitter,
  ) {}

  // ───────────── Generation ─────────────

  /**
   * Stats for questions with forDate in [weekStart, weekStart + 7). Null when fewer than `minQuestions` questions got
   * votes. Quick game questions are never part of it.
   */
  async compute(
    group: { id: string; timezone: string },
    weekStart: Date,
    opts: { minQuestions?: number; awardsHour: number; now?: Date },
  ): Promise<WeeklyAwardsData | null> {
    const where = { groupId: group.id, forDate: { gte: weekStart, lt: addDays(weekStart, 7) }, source: { not: 'QUICK' as const } };
    const questions = await this.prisma.groupQuestion.findMany({
      where: { ...where, answersCount: { gt: 0 } },
      select: {
        id: true,
        type: true,
        status: true,
        isAnonymous: true,
        options: true,
        revealedAt: true,
        openedAt: true,
        answers: { select: { userId: true, choice: true, createdAt: true, predictionCorrect: true } },
      },
    });
    if (questions.length < Math.max(1, opts.minQuestions ?? WEEKLY_MIN_QUESTIONS)) return null;

    const [messages, members, photo] = await Promise.all([
      this.prisma.message.findMany({
        where: { deletedAt: null, groupQuestion: where },
        select: { userId: true, groupQuestion: { select: { isAnonymous: true } } },
      }),
      this.prisma.groupMember.findMany({ where: { groupId: group.id }, select: { userId: true, joinedAt: true, leftAt: true } }),
      this.photoWinner(group, weekStart, opts.awardsHour, opts.now ?? new Date()),
    ]);

    const inputs = questions.map((q) => ({
      id: q.id,
      type: q.type,
      status: q.status,
      isAnonymous: q.isAnonymous,
      options: (Array.isArray(q.options) ? q.options : []) as unknown as StoredOption[],
      startedAt: q.revealedAt ?? q.openedAt,
      answers: q.answers.map((a) => ({
        userId: a.userId,
        choice: Array.isArray(a.choice) ? (a.choice as string[]) : [],
        createdAt: a.createdAt,
        predictionCorrect: a.predictionCorrect,
      })),
    }));
    const data = computeWeeklyAwards(
      {
        questions: inputs,
        messages: messages.map((m) => ({ userId: m.userId, isAnonymousQuestion: m.groupQuestion.isAnonymous })),
        members,
        photo,
      },
      { minQuestions: opts.minQuestions },
    );
    // Rivals and duos (PLAN §3.19): CLOSED, non-anonymous questions only — computeRivalries filters both itself.
    const { features } = await this.config.getPublicConfig();
    if (data && features.rivalries !== false) data.pairs = computeRivalries(inputs);
    return data;
  }

  /**
   * "Photo of the week": winner of the photo challenge (PLAN §3.13) that closed since the previous awards were due and
   * before these ones are (or before `now` for an early admin run). A challenge closes with the next day's questions,
   * often on Sunday evening after the awards hour — this window puts it into next week's awards instead of losing it.
   */
  private async photoWinner(
    group: { id: string; timezone: string },
    weekStart: Date,
    awardsHour: number,
    now: Date,
  ): Promise<{ userId: string; votes: number } | null> {
    const from = awardsDueAt(addDays(weekStart, -7), awardsHour, group.timezone);
    const dueAt = awardsDueAt(weekStart, awardsHour, group.timezone);
    const challenge = await this.prisma.photoChallenge.findFirst({
      where: {
        groupId: group.id,
        status: 'CLOSED',
        winnerSubmissionId: { not: null },
        closedAt: { gte: from, lt: now < dueAt ? now : dueAt },
      },
      orderBy: { closedAt: 'desc' },
      select: { winnerSubmissionId: true },
    });
    if (!challenge?.winnerSubmissionId) return null;
    const winner = await this.prisma.photoSubmission.findUnique({
      where: { id: challenge.winnerSubmissionId },
      select: { userId: true, votesCount: true, removedAt: true },
    });
    // A photo removed by moderation is no award.
    return winner && !winner.removedAt ? { userId: winner.userId, votes: winner.votesCount } : null;
  }

  /**
   * Creates the awards of one week. Idempotent through @@unique([groupId, weekStart]): an existing row is returned
   * with `created: false` — unless `replace` (admin) or it is older than `staleBefore` (an admin preview from earlier
   * in the week, replaced once by the scheduled run).
   */
  async generate(group: { id: string; timezone: string }, weekStart: Date, opts: GenerateOptions): Promise<GeneratedAwards | null> {
    const groupId = group.id;
    const key = { groupId_weekStart: { groupId, weekStart } };
    const weekEnd = addDays(weekStart, 7);
    const now = opts.now ?? new Date();
    const existing = opts.replace ? null : await this.prisma.weeklyAward.findUnique({ where: key });
    const stale = !!existing && !!opts.staleBefore && existing.createdAt < opts.staleBefore;
    if (existing && !stale) return { award: existing, created: false };

    const data = await this.compute(group, weekStart, { minQuestions: opts.minQuestions, awardsHour: opts.awardsHour, now });
    if (!data) return null;
    const json = data as unknown as Prisma.InputJsonValue;

    if (opts.replace) {
      const award = await this.prisma.weeklyAward.upsert({
        where: key,
        create: { groupId, weekStart, weekEnd, data: json, createdAt: now },
        update: { weekEnd, data: json, createdAt: now },
      });
      return { award, created: true };
    }
    if (existing && opts.staleBefore) {
      // Conditional, so two workers can't both "create" (and push) the same week.
      const { count } = await this.prisma.weeklyAward.updateMany({
        where: { id: existing.id, createdAt: { lt: opts.staleBefore } },
        data: { data: json, createdAt: now },
      });
      return { award: await this.prisma.weeklyAward.findUniqueOrThrow({ where: key }), created: count === 1 };
    }
    try {
      const award = await this.prisma.weeklyAward.create({ data: { groupId, weekStart, weekEnd, data: json, createdAt: now } });
      return { award, created: true };
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      return { award: await this.prisma.weeklyAward.findUniqueOrThrow({ where: key }), created: false };
    }
  }

  /** "🏆 This week's awards are in" to members with daily notifications on + `awards:ready` to the group room. */
  async notify(award: WeeklyAward, groupName: string): Promise<number> {
    const members = await this.prisma.groupMember.findMany({
      where: { groupId: award.groupId, leftAt: null, notifyDaily: true },
      select: { userId: true },
    });
    this.realtime.toGroup(award.groupId, 'awards:ready', { groupId: award.groupId, awardId: award.id });
    await this.push.enqueue({
      kind: 'awardsReady',
      userIds: members.map((m) => m.userId),
      vars: { group: groupName },
      data: { type: 'awards', groupId: award.groupId, awardId: award.id },
    });
    return members.length;
  }

  /**
   * Worker (hourly): for every live group where it is Sunday past `limits.weeklyAwardsHour` (group-local) — or Monday,
   * as a catch-up for the week that just ended — and that week has no awards yet → generate + notify. Weeks with fewer
   * than 3 answered questions get nothing. Returns how many were created. `groupId` limits the run to one group (tests).
   */
  async runDue(now: Date = new Date(), groupId?: string): Promise<number> {
    const { features, limits } = await this.config.getPublicConfig();
    if (features.weeklyAwards === false) return 0;
    const awardsHour = limits.weeklyAwardsHour;

    const groups = await this.prisma.group.findMany({
      where: { id: groupId, deletedAt: null, lastActivityAt: { gte: addDays(now, -ACTIVE_WITHIN_DAYS) } },
      select: { id: true, name: true, timezone: true },
    });
    const due = groups.flatMap((g) => {
      const passed = dailyTimePassed(g.timezone, awardsTime(awardsHour), now);
      const weekStart = dueWeekStart(localDate(g.timezone, now), passed);
      return weekStart ? [{ ...g, weekStart, dueAt: awardsDueAt(weekStart, awardsHour, g.timezone) }] : [];
    });
    if (due.length === 0) return 0;

    const existing = await this.prisma.weeklyAward.findMany({
      where: {
        groupId: { in: due.map((g) => g.id) },
        weekStart: { in: [...new Set(due.map((g) => g.weekStart.getTime()))].map((t) => new Date(t)) },
      },
      select: { groupId: true, weekStart: true, createdAt: true },
    });
    const createdAt = new Map(existing.map((a) => [`${a.groupId}:${formatDate(a.weekStart)}`, a.createdAt]));

    let created = 0;
    for (const g of due) {
      // Done once a row exists that was made at/after the due time (earlier ones are admin previews).
      const at = createdAt.get(`${g.id}:${formatDate(g.weekStart)}`);
      if (at && at >= g.dueAt) continue;
      try {
        const res = await this.generate(g, g.weekStart, { staleBefore: g.dueAt, awardsHour, now });
        if (res?.created) {
          created++;
          await this.notify(res.award, g.name);
        }
      } catch (err) {
        this.logger.warn(`weekly awards for group ${g.id} failed: ${(err as Error).message}`);
      }
    }
    return created;
  }

  // ───────────── Read API (members) ─────────────

  async list(groupId: string): Promise<WeeklyAwardsList> {
    const rows = await this.prisma.weeklyAward.findMany({
      where: { groupId },
      orderBy: { weekStart: 'desc' },
      take: AWARDS_LIST_LIMIT,
    });
    return { items: await this.resolve(groupId, rows) };
  }

  async detail(groupId: string, awardId: string): Promise<WeeklyAwards> {
    const row = await this.prisma.weeklyAward.findFirst({ where: { id: awardId, groupId } });
    if (!row) throw notFound('Awards not found');
    return (await this.resolve(groupId, [row]))[0]!;
  }

  /** Names/avatars at read time: only current members keep theirs (left / deleted → nickname null = "former member"). */
  private async resolve(groupId: string, rows: WeeklyAward[]): Promise<WeeklyAwards[]> {
    const { features } = await this.config.getPublicConfig();
    const showPairs = features.rivalries !== false;
    const stored = rows.map((row) => {
      const data = parseData(row.data);
      return { row, data, pairs: showPairs ? (data.pairs ?? []) : [] };
    });
    const ids = new Set(stored.flatMap((s) => [...s.data.awards.map((a) => a.userId), ...s.pairs.flatMap((p) => [p.a, p.b])]));
    const people = new Map<string, { nickname: string; avatarUrl: string | null }>();
    if (ids.size > 0) {
      const members = await this.prisma.groupMember.findMany({
        where: { groupId, userId: { in: [...ids] }, leftAt: null, user: { deletedAt: null } },
        select: { userId: true, nickname: true, user: { select: { avatarUrl: true } } },
      });
      for (const m of members) people.set(m.userId, { nickname: m.nickname, avatarUrl: m.user.avatarUrl });
    }
    const member = (userId: string): RecapMember => ({
      userId,
      nickname: people.get(userId)?.nickname ?? null,
      avatarUrl: people.get(userId)?.avatarUrl ?? null,
    });
    return stored.map(({ row, data, pairs }) => ({
      ...toAwardsBrief(row),
      groupId: row.groupId,
      totals: data.totals,
      awards: data.awards.map((a) => ({ key: a.key, member: member(a.userId), value: a.value })),
      pairs: pairs.map((p) => ({
        key: p.key,
        a: member(p.a),
        b: member(p.b),
        shared: p.shared,
        matches: p.matches,
        percent: p.percent,
      })),
    }));
  }
}

/** WeeklyAward.data as stored, tolerant of anything unexpected in the JSON. */
export function parseData(raw: unknown): WeeklyAwardsData {
  const d = (raw && typeof raw === 'object' ? raw : {}) as Partial<WeeklyAwardsData>;
  const awards = (Array.isArray(d.awards) ? d.awards : []).filter(
    (a): a is StoredAward =>
      !!a && typeof a.userId === 'string' && typeof a.value === 'number' && (AWARD_KEYS as readonly string[]).includes(a.key),
  );
  const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  const pairs = (Array.isArray(d.pairs) ? d.pairs : []).filter(
    (p): p is StoredPairAward =>
      !!p &&
      (RIVALRY_KEYS as readonly string[]).includes(p.key) &&
      typeof p.a === 'string' &&
      typeof p.b === 'string' &&
      p.a !== p.b &&
      isCount(p.shared) &&
      isCount(p.matches) &&
      isCount(p.percent),
  );
  return {
    version: d.version ?? 1,
    totals: {
      questions: d.totals?.questions ?? 0,
      answers: d.totals?.answers ?? 0,
      participationPct: d.totals?.participationPct ?? 0,
    },
    awards,
    pairs,
  };
}

export function toAwardsBrief(r: { id: string; weekStart: Date; weekEnd: Date; createdAt: Date }): WeeklyAwardsBrief {
  return {
    id: r.id,
    weekStart: formatDate(r.weekStart),
    weekEnd: formatDate(r.weekEnd),
    createdAt: r.createdAt.toISOString(),
  };
}
