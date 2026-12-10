import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { GroupAccessService } from '../groups/group-access.service.js';
import { badRequest, notFound } from '../common/errors.js';
import { normalizeLocale, pickText, type I18nText } from '../common/i18n.js';
import type { StoredOption } from '../questions/render.js';
import { parseData } from './awards.service.js';
import { computeMemberCard } from './member-card.stats.js';
import { agreesMostWith } from './rivalry.stats.js';
import type { MemberCard } from './awards.schemas.js';

/** Member card (PLAN §3.11): a member's profile inside one group — numbers, "most often picked for", titles. */
@Injectable()
export class MemberCardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly access: GroupAccessService,
  ) {}

  async card(groupId: string, targetUserId: string, viewerId: string): Promise<MemberCard> {
    const { group } = await this.access.requireMember(groupId, viewerId);
    const { features } = await this.config.getPublicConfig();
    if (features.memberCard === false) throw badRequest('FEATURE_DISABLED', 'Member cards are off');

    const members = await this.prisma.groupMember.findMany({
      where: { groupId },
      select: {
        userId: true,
        nickname: true,
        joinedAt: true,
        leftAt: true,
        streak: true,
        bestStreak: true,
        user: { select: { avatarUrl: true, deletedAt: true } },
      },
    });
    const target = members.find((m) => m.userId === targetUserId);
    if (!target || target.leftAt || target.user.deletedAt) throw notFound('Member not found');

    // Only closed questions; anonymous and quick game questions never count per person.
    const counted = { groupId, status: 'CLOSED' as const, isAnonymous: false, source: { not: 'QUICK' as const } };
    const [questions, messages, awards, challenges, viewer] = await Promise.all([
      this.prisma.groupQuestion.findMany({
        where: { ...counted, answersCount: { gt: 0 } },
        select: {
          id: true,
          forDate: true,
          type: true,
          status: true,
          isAnonymous: true,
          options: true,
          renderedText: true,
          answers: { select: { userId: true, choice: true, predictionCorrect: true } },
        },
      }),
      this.prisma.message.groupBy({
        by: ['userId'],
        where: { deletedAt: null, userId: { not: null }, groupQuestion: counted },
        _count: { _all: true },
      }),
      this.prisma.weeklyAward.findMany({ where: { groupId }, select: { data: true } }),
      this.prisma.photoChallenge.findMany({
        where: { groupId, status: 'CLOSED', winnerSubmissionId: { not: null } },
        select: { winnerSubmissionId: true },
      }),
      this.prisma.user.findUnique({ where: { id: viewerId }, select: { locale: true } }),
    ]);
    const winningIds = challenges.flatMap((c) => (c.winnerSubmissionId ? [c.winnerSubmissionId] : []));
    const winners = winningIds.length
      ? await this.prisma.photoSubmission.findMany({ where: { id: { in: winningIds }, removedAt: null }, select: { userId: true } })
      : [];

    const count = (ids: string[]) => {
      const m = new Map<string, number>();
      for (const id of ids) m.set(id, (m.get(id) ?? 0) + 1);
      return m;
    };
    const inputs = questions.map((q) => ({
      id: q.id,
      forDate: q.forDate,
      type: q.type,
      status: q.status,
      isAnonymous: q.isAnonymous,
      options: (Array.isArray(q.options) ? q.options : []) as unknown as StoredOption[],
      renderedText: (q.renderedText ?? {}) as I18nText,
      answers: q.answers.map((a) => ({
        userId: a.userId,
        choice: Array.isArray(a.choice) ? (a.choice as string[]) : [],
        predictionCorrect: a.predictionCorrect,
      })),
    }));
    const card = computeMemberCard(
      {
        questions: inputs,
        members,
        messages: new Map(messages.flatMap((m) => (m.userId ? [[m.userId, m._count._all] as const] : []))),
        weeklyAwards: count(awards.flatMap((a) => parseData(a.data).awards.map((x) => x.userId))),
        photoWins: count(winners.map((w) => w.userId)),
      },
      targetUserId,
    );

    // "Agrees most with" (PLAN §3.19) shows the requester's own voting pattern → only on their own card.
    const current = new Map(members.flatMap((m) => (!m.leftAt && !m.user.deletedAt ? [[m.userId, m] as const] : [])));
    const agreesWith =
      targetUserId === viewerId && features.rivalries !== false
        ? agreesMostWith(inputs, viewerId, new Set(current.keys())).map((p) => ({
            member: { userId: p.userId, nickname: current.get(p.userId)!.nickname, avatarUrl: current.get(p.userId)!.user.avatarUrl },
            shared: p.shared,
            matches: p.matches,
            percent: p.percent,
          }))
        : null;

    const locales = [normalizeLocale(viewer?.locale), group.locale];
    const { stats } = card;
    return {
      member: {
        userId: target.userId,
        nickname: target.nickname,
        avatarUrl: target.user.avatarUrl,
        role: target.userId === group.adminId ? 'ADMIN' : 'MEMBER',
        joinedAt: target.joinedAt.toISOString(),
      },
      stats: {
        votesReceived: stats.votesReceived,
        wins: stats.wins,
        answers: stats.answers,
        predictionHits: stats.predictionHits,
        predictionTotal: stats.predictionTotal,
        streak: stats.streak,
        bestStreak: stats.bestStreak,
        weeklyAwards: stats.weeklyAwards,
        photoWins: stats.photoWins,
      },
      topWins: card.topWins.map((w) => ({
        questionId: w.questionId,
        text: pickText(w.renderedText, ...locales),
        forDate: w.forDate,
        percent: w.percent,
        votes: w.votes,
      })),
      titles: card.titles,
      agreesWith,
    };
  }
}
