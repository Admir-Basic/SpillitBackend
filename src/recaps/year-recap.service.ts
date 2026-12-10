import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type Recap } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { PushQueue } from '../push/push.queue.js';
import { badRequest, notFound } from '../common/errors.js';
import { normalizeLocale, pickText, type I18nText } from '../common/i18n.js';
import { dailyTimePassed, formatDate, localDate, zonedToUtc } from '../common/time.js';
import type { StoredOption } from '../questions/render.js';
import type { RecapUserCount, RecapWinner as StoredWinner } from './recap.stats.js';
import type { RecapMember, RecapWinner } from './recaps.schemas.js';
import {
  computeYearRecap,
  dueYear,
  YEAR_MIN_CLOSED_QUESTIONS,
  YEAR_RECAP_HOUR,
  yearPeriod,
  type YearQuestionStat,
  type YearRecapData,
} from './year-recap.stats.js';
import type { GroupYearRecap, YearRecapBrief, YearRecapList, YearRecapQuestion } from './year-recap.schemas.js';

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/** Slot key of the question of the day (same value as DAILY_SLOT in the dispatcher). */
const DAILY_SLOT = 'DAILY';
const RECAP_TIME = `${String(YEAR_RECAP_HOUR).padStart(2, '0')}:00`;

export interface GeneratedYearRecap {
  recap: Recap;
  /** false = it already existed (unique groupId + kind + periodStart) and nothing changed. */
  created: boolean;
}

export interface YearGenerateOptions {
  /** Admin "generate now": recompute an existing row in place. */
  replace?: boolean;
  /** Scheduled run: an existing row created before this instant is an admin preview → recompute it once. */
  staleBefore?: Date;
  /** Minimum number of closed questions in the year (default 20). */
  minClosedQuestions?: number;
}

/** Instant from which the recap of `year` is generated: 1 January of the next year, 10:00 group-local. */
export function yearRecapDueAt(year: number, timezone: string): Date {
  return zonedToUtc(new Date(Date.UTC(year + 1, 0, 1)), RECAP_TIME, timezone);
}

/** Year in review (PLAN §3.16): generation (worker + admin on demand), push, and the members' read API. */
@Injectable()
export class YearRecapService {
  private readonly logger = new Logger(YearRecapService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly push: PushQueue,
  ) {}

  // ───────────── Generation ─────────────

  /** Stats over the CLOSED, non-quick questions with forDate in the calendar year. Null below the minimum. */
  async compute(groupId: string, year: number, minClosedQuestions?: number): Promise<YearRecapData | null> {
    const { start, end } = yearPeriod(year);
    const inYear = { groupId, forDate: { gte: start, lte: end }, source: { not: 'QUICK' as const } };
    const questions = await this.prisma.groupQuestion.findMany({
      where: { ...inYear, status: 'CLOSED' },
      select: {
        id: true,
        forDate: true,
        type: true,
        isAnonymous: true,
        slotKey: true,
        options: true,
        renderedText: true,
        answers: { select: { userId: true, choice: true } },
      },
    });
    if (questions.length < (minClosedQuestions ?? YEAR_MIN_CLOSED_QUESTIONS)) return null;

    const [messages, challenges] = await Promise.all([
      this.prisma.message.count({ where: { deletedAt: null, groupQuestion: { ...inYear, status: 'CLOSED' } } }),
      this.prisma.photoChallenge.findMany({
        where: { groupId, forDate: { gte: start, lte: end }, status: 'CLOSED', winnerSubmissionId: { not: null } },
        select: { id: true, winnerSubmissionId: true },
      }),
    ]);

    return computeYearRecap(
      {
        year,
        questions: questions.map((q) => ({
          id: q.id,
          forDate: q.forDate,
          type: q.type,
          isAnonymous: q.isAnonymous,
          isDaily: q.slotKey === DAILY_SLOT,
          options: (Array.isArray(q.options) ? q.options : []) as unknown as StoredOption[],
          renderedText: (q.renderedText ?? {}) as I18nText,
          // WRITE answers are { text } and TEAMS answers an assignment — neither is a list of option keys.
          answers: q.answers.map((a) => ({
            userId: a.userId,
            choice: Array.isArray(a.choice) ? a.choice.filter((c): c is string => typeof c === 'string') : [],
          })),
        })),
        messages,
        photoWinnerIds: await this.photoWinners(challenges),
      },
      { minClosedQuestions },
    );
  }

  /**
   * Winner per photo challenge. Photo rows are deleted after `limits.photoRetentionDays`, so the winner comes from the
   * coin ledger (PHOTO_WIN, one row per challenge) first and from the submission while it still exists. A photo removed
   * by moderation is no win.
   */
  private async photoWinners(challenges: { id: string; winnerSubmissionId: string | null }[]): Promise<string[]> {
    if (challenges.length === 0) return [];
    const [paid, submissions] = await Promise.all([
      this.prisma.coinTransaction.findMany({
        where: { reason: 'PHOTO_WIN', refType: 'photoChallenge', refId: { in: challenges.map((c) => c.id) }, amount: { gt: 0 } },
        select: { userId: true, refId: true },
      }),
      this.prisma.photoSubmission.findMany({
        where: { id: { in: challenges.flatMap((c) => (c.winnerSubmissionId ? [c.winnerSubmissionId] : [])) } },
        select: { id: true, userId: true, removedAt: true },
      }),
    ]);
    const byLedger = new Map(paid.map((p) => [p.refId, p.userId]));
    const bySubmission = new Map(submissions.map((s) => [s.id, s]));
    return challenges.flatMap((c) => {
      const s = c.winnerSubmissionId ? bySubmission.get(c.winnerSubmissionId) : undefined;
      if (s?.removedAt) return [];
      const userId = s?.userId ?? byLedger.get(c.id);
      return userId ? [userId] : [];
    });
  }

  /**
   * Creates the recap of one calendar year. Idempotent through @@unique([groupId, kind, periodStart]): an existing row
   * is returned with `created: false` — unless `replace` (admin) or it is older than `staleBefore` (an admin preview made
   * during the year, replaced once by the scheduled run).
   */
  async generate(groupId: string, year: number, opts: YearGenerateOptions = {}): Promise<GeneratedYearRecap | null> {
    const { start: periodStart, end: periodEnd } = yearPeriod(year);
    const key = { groupId_kind_periodStart: { groupId, kind: 'YEAR' as const, periodStart } };
    const existing = opts.replace ? null : await this.prisma.recap.findUnique({ where: key });
    const stale = !!existing && !!opts.staleBefore && existing.createdAt < opts.staleBefore;
    if (existing && !stale) return { recap: existing, created: false };

    const data = await this.compute(groupId, year, opts.minClosedQuestions);
    if (!data) return null;
    const json = data as unknown as Prisma.InputJsonValue;
    const now = new Date();

    if (opts.replace) {
      const recap = await this.prisma.recap.upsert({
        where: key,
        create: { groupId, kind: 'YEAR', periodStart, periodEnd, data: json },
        update: { periodEnd, data: json, createdAt: now },
      });
      return { recap, created: true };
    }
    if (existing && opts.staleBefore) {
      // Conditional, so two workers can't both "create" (and push) the same year.
      const { count } = await this.prisma.recap.updateMany({
        where: { id: existing.id, createdAt: { lt: opts.staleBefore } },
        data: { data: json, createdAt: now },
      });
      return { recap: await this.prisma.recap.findUniqueOrThrow({ where: key }), created: count === 1 };
    }
    try {
      const recap = await this.prisma.recap.create({ data: { groupId, kind: 'YEAR', periodStart, periodEnd, data: json } });
      return { recap, created: true };
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      return { recap: await this.prisma.recap.findUniqueOrThrow({ where: key }), created: false };
    }
  }

  /** "Your 2026 in review for {group} is ready ✨" to every current member ({count} = the year). */
  async notify(recap: Recap, groupName: string): Promise<number> {
    const members = await this.prisma.groupMember.findMany({
      where: { groupId: recap.groupId, leftAt: null },
      select: { userId: true },
    });
    const year = recap.periodStart.getUTCFullYear();
    await this.push.enqueue({
      kind: 'yearRecap',
      userIds: members.map((m) => m.userId),
      vars: { group: groupName, count: year },
      data: { type: 'yearRecap', groupId: recap.groupId, recapId: recap.id, year: String(year) },
    });
    return members.length;
  }

  /**
   * Worker (hourly, with the monthly recap job): for every live group where it is 1 January past 10:00 group-local
   * (2–7 January = catch-up) and last year has ≥ 20 closed questions and no recap yet → generate + push. Returns how
   * many were created. `groupId` limits the run to one group (tests).
   */
  async runDue(now: Date = new Date(), groupId?: string): Promise<number> {
    // Outside 31 Dec – 8 Jan (UTC) it can't be 1–7 January anywhere: nothing to do, no queries.
    const md = (now.getUTCMonth() + 1) * 100 + now.getUTCDate();
    if (md > 108 && md < 1231) return 0;
    const { features } = await this.config.getPublicConfig();
    if (features.yearRecap === false) return 0;

    const groups = await this.prisma.group.findMany({
      where: { id: groupId, deletedAt: null },
      select: { id: true, name: true, timezone: true },
    });
    const due = groups.flatMap((g) => {
      const year = dueYear(localDate(g.timezone, now), dailyTimePassed(g.timezone, RECAP_TIME, now));
      return year === null ? [] : [{ ...g, year, dueAt: yearRecapDueAt(year, g.timezone) }];
    });
    if (due.length === 0) return 0;

    const years = [...new Set(due.map((g) => g.year))];
    const ids = due.map((g) => g.id);
    const [existing, counts] = await Promise.all([
      this.prisma.recap.findMany({
        where: { kind: 'YEAR', groupId: { in: ids }, periodStart: { in: years.map((y) => yearPeriod(y).start) } },
        select: { groupId: true, periodStart: true, createdAt: true },
      }),
      // One grouped count per year instead of loading every group's questions.
      Promise.all(
        years.map(async (year) => {
          const { start, end } = yearPeriod(year);
          const rows = await this.prisma.groupQuestion.groupBy({
            by: ['groupId'],
            where: {
              groupId: { in: due.filter((g) => g.year === year).map((g) => g.id) },
              status: 'CLOSED',
              source: { not: 'QUICK' },
              forDate: { gte: start, lte: end },
            },
            _count: { _all: true },
          });
          return rows.map((r) => [`${r.groupId}:${year}`, r._count._all] as const);
        }),
      ),
    ]);
    const createdAt = new Map(existing.map((r) => [`${r.groupId}:${r.periodStart.getUTCFullYear()}`, r.createdAt]));
    const closed = new Map<string, number>(counts.flat());

    let created = 0;
    for (const g of due) {
      const k = `${g.id}:${g.year}`;
      // Done once a row exists that was made at/after the due time (earlier ones are admin previews).
      const at = createdAt.get(k);
      if (at && at >= g.dueAt) continue;
      if ((closed.get(k) ?? 0) < YEAR_MIN_CLOSED_QUESTIONS) continue;
      try {
        const res = await this.generate(g.id, g.year, { staleBefore: g.dueAt });
        if (res?.created) {
          created++;
          await this.notify(res.recap, g.name);
        }
      } catch (err) {
        this.logger.warn(`year recap for group ${g.id} failed: ${(err as Error).message}`);
      }
    }
    return created;
  }

  // ───────────── Read API (members) ─────────────

  private async enabled(): Promise<boolean> {
    const { features } = await this.config.getPublicConfig();
    return features.yearRecap !== false;
  }

  /** Newest year first. Empty while `features.yearRecap` is off. */
  async list(groupId: string): Promise<YearRecapList> {
    if (!(await this.enabled())) return { items: [] };
    const rows = await this.prisma.recap.findMany({
      where: { groupId, kind: 'YEAR' },
      orderBy: { periodStart: 'desc' },
      select: { id: true, periodStart: true, periodEnd: true, createdAt: true },
    });
    return { items: rows.map(toYearBrief) };
  }

  async detail(groupId: string, recapId: string, viewerId: string): Promise<GroupYearRecap> {
    if (!(await this.enabled())) throw badRequest('FEATURE_DISABLED', 'Year in review is turned off');
    const recap = await this.prisma.recap.findFirst({
      where: { id: recapId, groupId, kind: 'YEAR' },
      include: { group: { select: { name: true, locale: true } } },
    });
    if (!recap) throw notFound('Recap not found');
    const data = parseYearData(recap.data);
    const viewer = await this.prisma.user.findUnique({ where: { id: viewerId }, select: { locale: true } });
    const locales = [normalizeLocale(viewer?.locale), recap.group.locale];

    // Names/avatars at read time: only current members keep theirs.
    const ids = new Set<string>();
    for (const s of [data.mostPicked, data.mostActive, data.longestStreak, ...data.photoWins]) if (s) ids.add(s.userId);
    data.bestPair?.userIds.forEach((id) => ids.add(id));
    for (const q of [data.closestQuestion, data.mostOneSided]) {
      for (const w of q?.winners ?? []) {
        if (w.kind === 'member') ids.add(w.userId);
        if (w.kind === 'team') w.userIds.forEach((id) => ids.add(id));
      }
    }
    const rows = ids.size
      ? await this.prisma.groupMember.findMany({
          where: { groupId, userId: { in: [...ids] }, leftAt: null, user: { deletedAt: null } },
          select: { userId: true, nickname: true, user: { select: { avatarUrl: true } } },
        })
      : [];
    const people = new Map(rows.map((r) => [r.userId, { nickname: r.nickname, avatarUrl: r.user.avatarUrl }]));
    const member = (userId: string): RecapMember => ({
      userId,
      nickname: people.get(userId)?.nickname ?? null,
      avatarUrl: people.get(userId)?.avatarUrl ?? null,
    });
    const count = (s: RecapUserCount | null) => (s ? { member: member(s.userId), count: s.count } : null);
    const winner = (w: StoredWinner): RecapWinner => {
      if (w.kind === 'member') {
        const m = member(w.userId);
        return { kind: 'member', label: m.nickname, emoji: null, members: [m] };
      }
      if (w.kind === 'team') {
        const ms = w.userIds.map(member);
        const label = ms.every((m) => m.nickname) ? ms.map((m) => m.nickname).join(' & ') : null;
        return { kind: 'team', label, emoji: null, members: ms };
      }
      return { kind: 'option', label: pickText(w.label, ...locales), emoji: w.emoji, members: [] };
    };
    const question = (q: YearQuestionStat | null): YearRecapQuestion | null =>
      q
        ? {
            questionId: q.questionId,
            forDate: q.forDate,
            type: q.type as YearRecapQuestion['type'],
            text: pickText(q.renderedText, ...locales),
            totalVotes: q.totalVotes,
            topPct: q.topPct,
            marginPct: q.marginPct,
            winners: q.winners.map(winner),
          }
        : null;

    return {
      ...toYearBrief(recap),
      groupId,
      groupName: recap.group.name,
      questions: data.questions,
      totalVotes: data.totalVotes,
      messages: data.messages,
      mostPicked: count(data.mostPicked),
      mostActive: count(data.mostActive),
      longestStreak: data.longestStreak ? { member: member(data.longestStreak.userId), days: data.longestStreak.days } : null,
      busiestMonth: data.busiestMonth,
      closestQuestion: question(data.closestQuestion),
      mostOneSided: question(data.mostOneSided),
      bestPair: data.bestPair
        ? { members: data.bestPair.userIds.map(member), matches: data.bestPair.matches, shared: data.bestPair.shared }
        : null,
      photoWinners: data.photoWins.map((p) => ({ member: member(p.userId), count: p.count })),
    };
  }
}

/** Recap.data of a YEAR recap as stored, tolerant of missing fields. */
export function parseYearData(raw: unknown): YearRecapData {
  const d = (raw && typeof raw === 'object' ? raw : {}) as Partial<YearRecapData>;
  return {
    version: d.version ?? 1,
    year: d.year ?? 0,
    questions: d.questions ?? 0,
    totalVotes: d.totalVotes ?? 0,
    messages: d.messages ?? 0,
    mostPicked: d.mostPicked ?? null,
    mostActive: d.mostActive ?? null,
    longestStreak: d.longestStreak ?? null,
    busiestMonth: d.busiestMonth ?? null,
    closestQuestion: d.closestQuestion ?? null,
    mostOneSided: d.mostOneSided ?? null,
    bestPair: d.bestPair ?? null,
    photoWins: Array.isArray(d.photoWins) ? d.photoWins : [],
  };
}

export function toYearBrief(r: { id: string; periodStart: Date; periodEnd: Date; createdAt: Date }): YearRecapBrief {
  return {
    id: r.id,
    kind: 'YEAR',
    year: r.periodStart.getUTCFullYear(),
    periodStart: formatDate(r.periodStart),
    periodEnd: formatDate(r.periodEnd),
    createdAt: r.createdAt.toISOString(),
  };
}
