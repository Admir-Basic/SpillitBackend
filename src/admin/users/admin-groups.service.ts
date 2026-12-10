import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AppConfigService } from '../../app-config/app-config.service.js';
import { PackGrantService, type GrantedPack } from '../../economy/pack-grant.service.js';
import { conflict, notFound } from '../../common/errors.js';
import { pickText } from '../../common/i18n.js';
import { addDays, formatDate, localDate } from '../../common/time.js';
import { RECAP_PERIOD_DAYS } from '../../recaps/recap.stats.js';
import { RecapService } from '../../recaps/recap.service.js';
import { AwardsService } from '../../awards/awards.service.js';
import { weekStartOf } from '../../awards/awards.stats.js';
import type { StoredOption } from '../../questions/render.js';
import { tally } from '../../questions/results.js';
import type { AuthAdmin } from '../core/admin-auth.js';
import { AuditService } from '../core/audit.service.js';
import type {
  AdminGenerateAwardsResult,
  AdminGenerateRecapResult,
  AdminGrantPackResult,
  AdminGroupDetail,
  AdminGroupPage,
  AdminGroupsQuery,
  AdminQuestionResults,
} from './admin-groups.schemas.js';
import { iso, isoOrNull, isUuid, reportBriefInclude, toReportBrief, userStatus } from './admin-users.service.js';

type Tx = Prisma.TransactionClient;

const RECENT_QUESTIONS = 30;

/** Dashboard groups (PLAN §10.3): table, detail with aggregate results, soft delete, free pack. */
@Injectable()
export class AdminGroupsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: AppConfigService,
    private readonly packs: PackGrantService,
    private readonly recaps: RecapService,
    private readonly awards: AwardsService,
  ) {}

  async list(q: AdminGroupsQuery): Promise<AdminGroupPage> {
    const and: Prisma.GroupWhereInput[] = [];
    if (q.q) {
      const or: Prisma.GroupWhereInput[] = [
        { name: { contains: q.q, mode: 'insensitive' } },
        { shortId: { equals: q.q, mode: 'insensitive' } },
        { inviteCode: { equals: q.q } },
        { members: { some: { nickname: { contains: q.q, mode: 'insensitive' } } } },
      ];
      if (isUuid(q.q)) or.unshift({ id: q.q });
      and.push({ OR: or });
    }
    if (q.status === 'active') and.push({ deletedAt: null });
    if (q.status === 'deleted') and.push({ deletedAt: { not: null } });
    if (q.premium) and.push({ isPremium: q.premium === 'true' });
    if (q.locale) and.push({ locale: q.locale });
    const where: Prisma.GroupWhereInput = and.length ? { AND: and } : {};
    const orderBy: Prisma.GroupOrderByWithRelationInput[] = [{ [q.sort]: q.order }, { id: q.order }];

    const [total, groups] = await Promise.all([
      this.prisma.group.count({ where }),
      this.prisma.group.findMany({
        where,
        orderBy,
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: { _count: { select: { packs: true } } },
      }),
    ]);
    const nicknames = await this.adminNicknames(groups);

    return {
      items: groups.map((g) => ({
        id: g.id,
        name: g.name,
        shortId: g.shortId,
        admin: { id: g.adminId, nickname: nicknames.get(`${g.id}:${g.adminId}`) ?? null },
        memberCount: g.memberCount,
        createdAt: iso(g.createdAt),
        lastActivityAt: iso(g.lastActivityAt),
        packsBought: g._count.packs,
        isPremium: g.isPremium,
        locale: g.locale,
        questionDays: g.questionDays,
        status: g.deletedAt ? 'deleted' : 'active',
        deletedAt: isoOrNull(g.deletedAt),
      })),
      total,
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  async detail(id: string): Promise<AdminGroupDetail> {
    const group = await this.prisma.group.findUnique({
      where: { id },
      include: {
        members: {
          orderBy: { joinedAt: 'asc' },
          include: { user: { select: { displayName: true, bannedAt: true, deletedAt: true } } },
        },
        packs: {
          orderBy: { boughtAt: 'desc' },
          include: { pack: { select: { id: true, slug: true, name: true, emoji: true } } },
        },
        questions: {
          orderBy: [{ forDate: 'desc' }, { createdAt: 'desc' }],
          take: RECENT_QUESTIONS,
          include: { groupPack: { select: { pack: { select: { slug: true } } } } },
        },
      },
    });
    if (!group) throw notFound('Group not found');
    const { limits } = await this.config.getPublicConfig();
    const nick = new Map(group.members.map((m) => [m.userId, m.nickname]));

    // Only the choices — never userIds — are read, so who voted for what can't leak, anonymous or not.
    const answers = await this.prisma.answer.findMany({
      where: { groupQuestionId: { in: group.questions.map((q) => q.id) } },
      select: { groupQuestionId: true, choice: true },
    });
    const byQuestion = new Map<string, string[][]>();
    for (const a of answers) {
      const list = byQuestion.get(a.groupQuestionId) ?? [];
      list.push(Array.isArray(a.choice) ? (a.choice as string[]) : []);
      byQuestion.set(a.groupQuestionId, list);
    }

    const reportIds = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT r.id FROM "Report" r
      LEFT JOIN "GroupQuestion" q ON r."targetType" = 'QUESTION' AND q.id::text = r."targetId"
      LEFT JOIN "Message" m ON r."targetType" = 'MESSAGE' AND m.id::text = r."targetId"
      LEFT JOIN "GroupQuestion" mq ON mq.id = m."groupQuestionId"
      LEFT JOIN "PhotoSubmission" ps ON r."targetType" = 'PHOTO' AND ps.id::text = r."targetId"
      LEFT JOIN "PhotoChallenge" pc ON pc.id = ps."challengeId"
      LEFT JOIN "Answer" an ON r."targetType" = 'ANSWER' AND an.id::text = r."targetId"
      LEFT JOIN "GroupQuestion" aq ON aq.id = an."groupQuestionId"
      WHERE (r."targetType" = 'GROUP' AND r."targetId" = ${id}) OR q."groupId" = ${id}::uuid OR mq."groupId" = ${id}::uuid
        OR pc."groupId" = ${id}::uuid OR aq."groupId" = ${id}::uuid
      ORDER BY r."createdAt" DESC LIMIT 50`;
    const reports = await this.prisma.report.findMany({
      where: { id: { in: reportIds.map((r) => r.id) } },
      include: reportBriefInclude,
      orderBy: { createdAt: 'desc' },
    });

    return {
      group: {
        id: group.id,
        name: group.name,
        shortId: group.shortId,
        admin: { id: group.adminId, nickname: nick.get(group.adminId) ?? null },
        timezone: group.timezone,
        dailyTime: group.dailyTime,
        questionDays: group.questionDays,
        tone: group.tone,
        allowAdult: group.allowAdult,
        requireApproval: group.requireApproval,
        isPremium: group.isPremium,
        locale: group.locale,
        memberCount: group.memberCount,
        createdAt: iso(group.createdAt),
        lastActivityAt: iso(group.lastActivityAt),
        deletedAt: isoOrNull(group.deletedAt),
        status: group.deletedAt ? 'deleted' : 'active',
      },
      members: group.members.map((m) => ({
        userId: m.userId,
        displayName: m.user.displayName,
        nickname: m.nickname,
        role: m.role,
        streak: m.streak,
        bestStreak: m.bestStreak,
        joinedAt: iso(m.joinedAt),
        leftAt: isoOrNull(m.leftAt),
        userStatus: userStatus(m.user),
      })),
      questions: group.questions.map((q) => ({
        id: q.id,
        forDate: formatDate(q.forDate),
        slotKey: q.slotKey,
        source: q.source,
        type: q.type,
        status: q.status,
        text: pickText(q.renderedText, group.locale),
        isAnonymous: q.isAnonymous,
        templateId: q.templateId,
        packSlug: q.groupPack?.pack.slug ?? null,
        answersCount: q.answersCount,
        messagesCount: q.messagesCount,
        results: aggregate(q, byQuestion.get(q.id) ?? [], group.locale, limits.anonymousResultsMinVotes),
      })),
      packs: group.packs.map((gp) => ({
        id: gp.id,
        pack: { id: gp.pack.id, slug: gp.pack.slug, name: pickText(gp.pack.name, 'en'), emoji: gp.pack.emoji },
        paidWith: gp.paidWith,
        boughtBy: gp.boughtById ? { id: gp.boughtById, nickname: nick.get(gp.boughtById) ?? null } : null,
        boughtAt: iso(gp.boughtAt),
        totalQuestions: gp.totalQuestions,
        remainingQuestions: gp.remainingQuestions,
      })),
      reports: reports.map(toReportBrief),
    };
  }

  async remove(id: string, admin: AuthAdmin): Promise<{ ok: true }> {
    const group = await this.prisma.group.findUnique({ where: { id }, select: { deletedAt: true } });
    if (!group) throw notFound('Group not found');
    if (group.deletedAt) throw conflict('INVALID_STATE', 'The group is already deleted');
    await this.prisma.$transaction((tx) => this.softDeleteTx(tx, id, admin.adminId, {}));
    return { ok: true };
  }

  /** Same as the app's group delete (deletedAt); false when already deleted. */
  async softDeleteTx(tx: Tx, groupId: string, adminId: string, diff: Record<string, unknown>): Promise<boolean> {
    const res = await tx.group.updateMany({ where: { id: groupId, deletedAt: null }, data: { deletedAt: new Date() } });
    if (res.count === 0) return false;
    await this.audit.log(adminId, 'group.delete', 'group', groupId, diff, tx);
    return true;
  }

  /**
   * Free pack for a group (PaidWith FREE). All PackGrantService.assertAvailable rules apply except "the free starter
   * only once per group" — admins may hand it out again. The group admin is recorded as the receiver.
   */
  async grantPack(groupId: string, packSlug: string, admin: AuthAdmin): Promise<AdminGrantPackResult> {
    const [group, pack] = await Promise.all([
      this.prisma.group.findUnique({ where: { id: groupId }, select: { adminId: true, deletedAt: true } }),
      this.prisma.pack.findUnique({ where: { slug: packSlug } }),
    ]);
    if (!group || group.deletedAt) throw notFound('Group not found');
    if (!pack) throw notFound('Pack not found');

    const granted = await this.prisma.$transaction(async (tx): Promise<GrantedPack> => {
      await tx.$queryRaw`SELECT id FROM "Group" WHERE id = ${groupId}::uuid FOR UPDATE`;
      // priceCoins 0 → the "free pack once" check; a non-zero stand-in skips only that rule.
      await this.packs.assertAvailable(tx, groupId, { ...pack, priceCoins: pack.priceCoins === 0 ? 1 : pack.priceCoins });
      const g = await this.packs.grant(tx, { groupId, packId: pack.id, userId: group.adminId, paidWith: 'FREE' });
      await this.audit.log(admin.adminId, 'group.pack.grant', 'group', groupId, { packSlug: pack.slug, groupPackId: g.groupPackId }, tx);
      return g;
    });
    await this.packs.announce(granted);
    return { groupPackId: granted.groupPackId, packSlug: granted.packSlug, firstQuestionId: granted.firstQuestionId };
  }

  async generateRecap(groupId: string, admin: AuthAdmin): Promise<AdminGenerateRecapResult> {
    const group = await this.prisma.group.findUnique({
      where: { id: groupId },
      select: { name: true, timezone: true, deletedAt: true },
    });
    if (!group || group.deletedAt) throw notFound('Group not found');
    const periodEnd = addDays(localDate(group.timezone), 1);
    const periodStart = addDays(periodEnd, -RECAP_PERIOD_DAYS);
    const res = await this.recaps.generate(groupId, periodStart, periodEnd, { replace: true });
    if (!res) throw conflict('INVALID_STATE', 'No answered questions in the last 30 days');
    await this.audit.log(admin.adminId, 'group.recap', 'group', groupId, {
      recapId: res.recap.id,
      periodStart: formatDate(periodStart),
      periodEnd: formatDate(periodEnd),
    });
    const pushedTo = await this.recaps.notify(res.recap, group.name);
    return {
      recapId: res.recap.id,
      periodStart: formatDate(periodStart),
      periodEnd: formatDate(periodEnd),
      pushedTo,
    };
  }

  /** Weekly awards (PLAN §3.10) for the current week so far: one answered question is enough, recomputed in place. */
  async generateAwards(groupId: string, admin: AuthAdmin): Promise<AdminGenerateAwardsResult> {
    const group = await this.prisma.group.findUnique({
      where: { id: groupId },
      select: { id: true, name: true, timezone: true, deletedAt: true },
    });
    if (!group || group.deletedAt) throw notFound('Group not found');
    const { limits } = await this.config.getPublicConfig();
    const weekStart = weekStartOf(localDate(group.timezone));
    const res = await this.awards.generate(group, weekStart, {
      replace: true,
      minQuestions: 1,
      awardsHour: limits.weeklyAwardsHour,
    });
    if (!res) throw conflict('INVALID_STATE', 'No answered questions this week');
    const result = {
      awardId: res.award.id,
      weekStart: formatDate(res.award.weekStart),
      weekEnd: formatDate(res.award.weekEnd),
    };
    await this.audit.log(admin.adminId, 'group.awards', 'group', groupId, result);
    const pushedTo = await this.awards.notify(res.award, group.name);
    return { ...result, pushedTo };
  }

  private async adminNicknames(groups: { id: string; adminId: string }[]): Promise<Map<string, string>> {
    if (groups.length === 0) return new Map();
    const rows = await this.prisma.groupMember.findMany({
      where: { OR: groups.map((g) => ({ groupId: g.id, userId: g.adminId })) },
      select: { groupId: true, userId: true, nickname: true },
    });
    return new Map(rows.map((r) => [`${r.groupId}:${r.userId}`, r.nickname]));
  }
}

/** Per-option counts for the dashboard; anonymous questions below the minimum stay hidden. Never voter ids. */
function aggregate(
  q: { type: string; options: unknown; isAnonymous: boolean },
  choices: string[][],
  locale: string,
  anonymousMinVotes: number,
): AdminQuestionResults {
  const options = (Array.isArray(q.options) ? q.options : []) as StoredOption[];
  if (q.type === 'TEAMS') return { totalVotes: choices.length, hidden: true, options: [] };
  const t = tally(
    options,
    choices.map((choice) => ({ userId: '', choice })),
    { isAnonymous: true, anonymousMinVotes: q.isAnonymous ? anonymousMinVotes : 0 },
  );
  const labels = new Map(options.map((o) => [o.key, optionLabel(o, locale)]));
  return {
    totalVotes: t.totalVotes,
    hidden: t.hidden,
    options: t.options.map((o) => ({ key: o.key, label: labels.get(o.key) ?? o.key, votes: o.votes, percent: o.percent })),
  };
}

function optionLabel(o: StoredOption, locale: string): string {
  switch (o.kind) {
    case 'member':
      return o.nickname;
    case 'option':
      return [o.emoji, pickText(o.label, locale)].filter(Boolean).join(' ');
    case 'team':
      return o.members.map((m) => m.nickname).join(' & ');
  }
}
