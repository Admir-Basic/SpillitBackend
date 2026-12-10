import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type Recap } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PushQueue } from '../push/push.queue.js';
import { notFound } from '../common/errors.js';
import { normalizeLocale, pickText, type I18nText } from '../common/i18n.js';
import { addDays, formatDate, localDate } from '../common/time.js';
import type { StoredOption } from '../questions/render.js';
import {
  computeRecap,
  latestFinishedPeriod,
  RECAP_PERIOD_DAYS,
  type RecapData,
  type RecapUserCount,
  type RecapWinner as StoredWinner,
} from './recap.stats.js';
import type { GroupRecap, RecapBrief, RecapList, RecapMember, RecapWinner } from './recaps.schemas.js';

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

export interface GeneratedRecap {
  recap: Recap;
  /** false = it already existed (unique groupId + periodStart) and nothing changed. */
  created: boolean;
}

/** Monthly recap (PLAN §3.4): generation (worker every hour + admin "now"), push, and the members' read API. */
@Injectable()
export class RecapService {
  private readonly logger = new Logger(RecapService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushQueue,
  ) {}

  // ───────────── Generation ─────────────

  /** Stats for questions with forDate in [periodStart, periodEnd). Null when nothing was answered in the period. */
  async compute(groupId: string, periodStart: Date, periodEnd: Date): Promise<RecapData | null> {
    // Quick game questions (PLAN §3.7) are not part of the monthly recap.
    const where = { groupId, forDate: { gte: periodStart, lt: periodEnd }, source: { not: 'QUICK' as const } };
    const questions = await this.prisma.groupQuestion.findMany({
      where: { ...where, answersCount: { gt: 0 } },
      select: {
        id: true,
        forDate: true,
        type: true,
        isAnonymous: true,
        options: true,
        renderedText: true,
        revealedAt: true,
        openedAt: true,
        messagesCount: true,
        answers: { select: { userId: true, choice: true, createdAt: true } },
        ratings: { select: { value: true } },
      },
    });
    if (questions.length === 0) return null;

    const [messages, members] = await Promise.all([
      this.prisma.message.findMany({
        where: { deletedAt: null, groupQuestion: where },
        select: { userId: true, groupQuestion: { select: { isAnonymous: true } }, _count: { select: { reactions: true } } },
      }),
      this.prisma.groupMember.findMany({
        where: { groupId },
        select: { userId: true, joinedAt: true, leftAt: true, streak: true, bestStreak: true },
      }),
    ]);

    return computeRecap({
      questions: questions.map((q) => ({
        id: q.id,
        forDate: q.forDate,
        type: q.type,
        isAnonymous: q.isAnonymous,
        options: (Array.isArray(q.options) ? q.options : []) as unknown as StoredOption[],
        renderedText: (q.renderedText ?? {}) as I18nText,
        startedAt: q.revealedAt ?? q.openedAt,
        messagesCount: q.messagesCount,
        answers: q.answers.map((a) => ({
          userId: a.userId,
          choice: Array.isArray(a.choice) ? (a.choice as string[]) : [],
          createdAt: a.createdAt,
        })),
        ratings: q.ratings.map((r) => r.value),
      })),
      messages: messages.map((m) => ({
        userId: m.userId,
        isAnonymousQuestion: m.groupQuestion.isAnonymous,
        reactions: m._count.reactions,
      })),
      members,
    });
  }

  /**
   * Creates the recap for a period. Idempotent through @@unique([groupId, periodStart]): an existing recap is returned
   * with `created: false`. `replace` (admin "generate now") recomputes an existing one in place instead.
   */
  async generate(
    groupId: string,
    periodStart: Date,
    periodEnd: Date,
    opts: { replace?: boolean } = {},
  ): Promise<GeneratedRecap | null> {
    if (!opts.replace) {
      const existing = await this.prisma.recap.findUnique({ where: { groupId_kind_periodStart: { groupId, kind: 'MONTH', periodStart } } });
      if (existing) return { recap: existing, created: false };
    }
    const data = await this.compute(groupId, periodStart, periodEnd);
    if (!data) return null;
    const json = data as unknown as Prisma.InputJsonValue;

    if (opts.replace) {
      const recap = await this.prisma.recap.upsert({
        where: { groupId_kind_periodStart: { groupId, kind: 'MONTH', periodStart } },
        create: { groupId, periodStart, periodEnd, data: json },
        update: { periodEnd, data: json, createdAt: new Date() },
      });
      return { recap, created: true };
    }
    try {
      const recap = await this.prisma.recap.create({ data: { groupId, periodStart, periodEnd, data: json } });
      return { recap, created: true };
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      const recap = await this.prisma.recap.findUniqueOrThrow({ where: { groupId_kind_periodStart: { groupId, kind: 'MONTH', periodStart } } });
      return { recap, created: false };
    }
  }

  /** "Your monthly recap for {group} is ready 🎉" to every current member. */
  async notify(recap: Recap, groupName: string): Promise<number> {
    const members = await this.prisma.groupMember.findMany({
      where: { groupId: recap.groupId, leftAt: null },
      select: { userId: true },
    });
    await this.push.enqueue({
      kind: 'recapReady',
      userIds: members.map((m) => m.userId),
      vars: { group: groupName },
      data: { type: 'recap', groupId: recap.groupId, recapId: recap.id },
    });
    return members.length;
  }

  /**
   * Worker (hourly): for every live group whose latest 30-day period (from recapAnchorDate, group-local) has ended and
   * has no recap yet → generate + push. Periods without answered questions are skipped (no recap). Returns how many
   * recaps were created. `groupId` limits the run to one group (tests).
   */
  async runDue(now: Date = new Date(), groupId?: string): Promise<number> {
    // Rough DB filter (anchor at least 29 UTC days ago); the exact check happens in the group's timezone.
    const groups = await this.prisma.group.findMany({
      where: { id: groupId, deletedAt: null, recapAnchorDate: { lte: addDays(now, -(RECAP_PERIOD_DAYS - 1)) } },
      select: { id: true, name: true, timezone: true, recapAnchorDate: true },
    });
    const due = groups.flatMap((g) => {
      const period = latestFinishedPeriod(g.recapAnchorDate, localDate(g.timezone, now));
      return period ? [{ ...g, period }] : [];
    });
    if (due.length === 0) return 0;

    const existing = await this.prisma.recap.findMany({
      where: { kind: 'MONTH', OR: due.map((g) => ({ groupId: g.id, periodStart: g.period.start })) },
      select: { groupId: true, periodStart: true },
    });
    const done = new Set(existing.map((r) => `${r.groupId}:${formatDate(r.periodStart)}`));

    let created = 0;
    for (const g of due) {
      if (done.has(`${g.id}:${formatDate(g.period.start)}`)) continue;
      try {
        const res = await this.generate(g.id, g.period.start, g.period.end);
        if (res?.created) {
          created++;
          await this.notify(res.recap, g.name);
        }
      } catch (err) {
        this.logger.warn(`recap for group ${g.id} failed: ${(err as Error).message}`);
      }
    }
    return created;
  }

  // ───────────── Read API (members) ─────────────

  async list(groupId: string): Promise<RecapList> {
    const rows = await this.prisma.recap.findMany({
      // Monthly only: year recaps (PLAN §3.16) have their own endpoints, old app versions never see them here.
      where: { groupId, kind: 'MONTH' },
      orderBy: { periodStart: 'desc' },
      select: { id: true, periodStart: true, periodEnd: true, createdAt: true },
    });
    return { items: rows.map(toBrief) };
  }

  async latest(groupId: string): Promise<RecapBrief | null> {
    const row = await this.prisma.recap.findFirst({
      // Monthly only: year recaps (PLAN §3.16) have their own endpoints, old app versions never see them here.
      where: { groupId, kind: 'MONTH' },
      orderBy: { periodStart: 'desc' },
      select: { id: true, periodStart: true, periodEnd: true, createdAt: true },
    });
    return row ? toBrief(row) : null;
  }

  async detail(groupId: string, recapId: string, viewerId: string): Promise<GroupRecap> {
    const recap = await this.prisma.recap.findFirst({ where: { id: recapId, groupId, kind: 'MONTH' }, include: { group: true } });
    if (!recap) throw notFound('Recap not found');
    const data = recap.data as unknown as RecapData;
    const viewer = await this.prisma.user.findUnique({ where: { id: viewerId }, select: { locale: true } });
    const locales = [normalizeLocale(viewer?.locale), recap.group.locale];

    // Names/avatars at read time: only current members keep theirs.
    const ids = new Set<string>();
    const add = (s: { userId: string } | null) => s && ids.add(s.userId);
    [data.mostPicked, data.mostWins, data.fastestVoter, data.longestStreak, data.chattiest, data.mostReactions].forEach(add);
    for (const q of data.topQuestions) {
      for (const w of q.winners) {
        if (w.kind === 'member') ids.add(w.userId);
        if (w.kind === 'team') w.userIds.forEach((id) => ids.add(id));
      }
    }
    const rows = await this.prisma.groupMember.findMany({
      where: { groupId, userId: { in: [...ids] }, leftAt: null, user: { deletedAt: null } },
      select: { userId: true, nickname: true, user: { select: { avatarUrl: true } } },
    });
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

    return {
      ...toBrief(recap),
      groupId,
      groupName: recap.group.name,
      questionsAnswered: data.questionsAnswered,
      totalVotes: data.totalVotes,
      messages: data.messages,
      participationPct: data.participationPct,
      mostPicked: count(data.mostPicked),
      mostWins: count(data.mostWins),
      fastestVoter: data.fastestVoter
        ? { member: member(data.fastestVoter.userId), medianSeconds: data.fastestVoter.medianSeconds, answers: data.fastestVoter.answers }
        : null,
      longestStreak: data.longestStreak ? { member: member(data.longestStreak.userId), days: data.longestStreak.days } : null,
      chattiest: count(data.chattiest),
      mostReactions: count(data.mostReactions),
      topQuestions: data.topQuestions.map((q) => ({
        questionId: q.questionId,
        forDate: q.forDate,
        type: q.type,
        isAnonymous: q.isAnonymous,
        text: pickText(q.renderedText, ...locales),
        rating: q.rating,
        messagesCount: q.messagesCount,
        totalVotes: q.totalVotes,
        winners: q.isAnonymous ? [] : q.winners.map(winner),
      })),
    };
  }
}

function toBrief(r: { id: string; periodStart: Date; periodEnd: Date; createdAt: Date }): RecapBrief {
  return {
    id: r.id,
    periodStart: formatDate(r.periodStart),
    periodEnd: formatDate(r.periodEnd),
    createdAt: r.createdAt.toISOString(),
  };
}
