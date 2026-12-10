import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type Group } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { DispatchService, DAILY_SLOT } from '../questions/dispatch.service.js';
import { PushQueue } from '../push/push.queue.js';
import { RealtimeEmitter } from '../realtime/realtime.emitter.js';
import { env } from '../config/env.js';
import { conflict, forbidden, notFound } from '../common/errors.js';
import { newInviteCode, newShortId, normalizeShortId } from '../common/ids.js';
import { normalizeLocale } from '../common/i18n.js';
import { formatDate, localDate, nextQuestionDate, zonedToUtc } from '../common/time.js';
import { ReferralsService } from '../economy/referrals.service.js';
import { PhotoChallengeService } from '../photo/photo-challenge.service.js';
import { GroupAccessService } from './group-access.service.js';
import type {
  CreateGroupRequest,
  CreateJoinRequestRequest,
  GroupDetail,
  GroupList,
  InvitePreview,
  JoinGroupRequest,
  JoinRequestList,
  JoinResult,
  UpdateGroupRequest,
  UpdateMyMembershipRequest,
} from './groups.schemas.js';

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

@Injectable()
export class GroupsService {
  private readonly logger = new Logger(GroupsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GroupAccessService,
    private readonly config: AppConfigService,
    private readonly dispatch: DispatchService,
    private readonly push: PushQueue,
    private readonly realtime: RealtimeEmitter,
    private readonly referrals: ReferralsService,
    private readonly photos: PhotoChallengeService,
  ) {}

  // ───────────── List / detail ─────────────

  async list(userId: string): Promise<GroupList> {
    const { limits } = await this.config.getPublicConfig();
    const memberships = await this.prisma.groupMember.findMany({
      where: { userId, leftAt: null, group: { deletedAt: null } },
      include: {
        group: {
          include: {
            members: {
              where: { leftAt: null },
              orderBy: { joinedAt: 'asc' },
              take: 4,
              select: { userId: true, nickname: true, user: { select: { avatarUrl: true } } },
            },
          },
        },
      },
      orderBy: { group: { lastActivityAt: 'desc' } },
    });

    const groupIds = memberships.map((m) => m.groupId);
    const open = await this.prisma.groupQuestion.findMany({
      // Quick game questions (PLAN §3.7) are not slots - they don't count as "new questions" on the home card.
      where: { groupId: { in: groupIds }, status: { not: 'CLOSED' }, source: { not: 'QUICK' } },
      select: { groupId: true, status: true, answers: { where: { userId }, select: { id: true } } },
    });

    return {
      items: memberships.map(({ group, role }) => {
        const mine = open.filter((q) => q.groupId === group.id);
        return {
          id: group.id,
          name: group.name,
          memberCount: group.memberCount,
          isActive: group.memberCount >= limits.minActiveMembers,
          membersPreview: group.members.map((m) => ({ userId: m.userId, nickname: m.nickname, avatarUrl: m.user.avatarUrl })),
          myRole: role,
          pendingCount: mine.filter((q) => q.status === 'WAITING' || q.answers.length === 0).length,
          answeredCount: mine.filter((q) => q.status === 'OPEN' && q.answers.length > 0).length,
          lastActivityAt: group.lastActivityAt.toISOString(),
          createdAt: group.createdAt.toISOString(),
        };
      }),
    };
  }

  async detail(groupId: string, userId: string): Promise<GroupDetail> {
    const { group, member } = await this.access.requireMember(groupId, userId);
    const { limits, premium, prices } = await this.config.getPublicConfig();
    const me = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { referralCode: true, isPremium: true } });
    const saveUntil =
      member.lostStreak && member.lostStreakAt
        ? new Date(member.lostStreakAt.getTime() + limits.streakSaveHours * 3_600_000)
        : null;
    const canSave = !!saveUntil && saveUntil > new Date() && prices.streakSave >= 0;
    let streakSaveFree = false;
    if (canSave && me.isPremium && premium.freeStreakSavesPerMonth > 0) {
      const now = new Date();
      const usedFree = await this.prisma.coinTransaction.count({
        where: {
          userId,
          reason: 'STREAK_SAVE',
          amount: 0,
          createdAt: { gte: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)) },
        },
      });
      streakSaveFree = usedFree < premium.freeStreakSavesPerMonth;
    }
    const [members, pendingRequestsCount, latestRecap, latestAwards] = await Promise.all([
      this.prisma.groupMember.findMany({
        where: { groupId, leftAt: null },
        orderBy: { joinedAt: 'asc' },
        include: { user: { select: { avatarUrl: true } } },
      }),
      group.adminId === userId ? this.prisma.joinRequest.count({ where: { groupId, status: 'PENDING' } }) : 0,
      this.prisma.recap.findFirst({
        where: { groupId, kind: 'MONTH' },
        orderBy: { periodStart: 'desc' },
        select: { id: true, periodStart: true, periodEnd: true, createdAt: true },
      }),
      this.prisma.weeklyAward.findFirst({
        where: { groupId },
        orderBy: { weekStart: 'desc' },
        select: { id: true, weekStart: true, weekEnd: true, createdAt: true },
      }),
    ]);

    const cooldownMs = limits.dailyTimeChangeCooldownDays * 86_400_000;
    const changeableAt = group.dailyTimeChangedAt ? new Date(group.dailyTimeChangedAt.getTime() + cooldownMs) : null;

    return {
      id: group.id,
      name: group.name,
      shortId: group.shortId,
      inviteCode: group.inviteCode,
      // Each member shares their own link: ?r=<referral code> credits them when a new friend joins (PLAN §7.1).
      inviteUrl: `${env().INVITE_BASE_URL}/${group.inviteCode}?r=${me.referralCode}`,
      dailyTime: group.dailyTime,
      timezone: group.timezone,
      dailyTimeChangeableAt: changeableAt && changeableAt > new Date() ? changeableAt.toISOString() : null,
      questionDays: group.questionDays,
      tone: group.tone,
      allowAdult: group.allowAdult,
      requireApproval: group.requireApproval,
      isPremium: group.isPremium,
      locale: group.locale,
      memberCount: group.memberCount,
      maxMembers: limits.maxMembers,
      minActiveMembers: limits.minActiveMembers,
      isActive: group.memberCount >= limits.minActiveMembers,
      adminId: group.adminId,
      createdAt: group.createdAt.toISOString(),
      members: members.map((m) => ({
        userId: m.userId,
        nickname: m.nickname,
        avatarUrl: m.user.avatarUrl,
        role: m.userId === group.adminId ? 'ADMIN' : 'MEMBER',
        joinedAt: m.joinedAt.toISOString(),
        streak: m.streak,
      })),
      me: {
        role: member.role,
        nickname: member.nickname,
        joinedAt: member.joinedAt.toISOString(),
        streak: member.streak,
        lostStreak: canSave ? member.lostStreak : null,
        streakSaveUntil: canSave && saveUntil ? saveUntil.toISOString() : null,
        streakSaveFree,
        notifyDaily: member.notifyDaily,
        notifyChat: member.notifyChat,
        notifyReminders: member.notifyReminders,
      },
      pendingRequestsCount,
      latestRecap: latestRecap
        ? {
            id: latestRecap.id,
            periodStart: formatDate(latestRecap.periodStart),
            periodEnd: formatDate(latestRecap.periodEnd),
            createdAt: latestRecap.createdAt.toISOString(),
          }
        : null,
      latestAwards: latestAwards
        ? {
            id: latestAwards.id,
            weekStart: formatDate(latestAwards.weekStart),
            weekEnd: formatDate(latestAwards.weekEnd),
            createdAt: latestAwards.createdAt.toISOString(),
          }
        : null,
    };
  }

  // ───────────── Create ─────────────

  async create(userId: string, input: CreateGroupRequest): Promise<GroupDetail> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { locale: true, displayName: true } });
    const group = await this.withUniqueCodes((codes) =>
      this.prisma.$transaction(async (tx) => {
        const g = await tx.group.create({
          data: {
            ...codes,
            name: input.name,
            adminId: userId,
            dailyTime: input.dailyTime,
            timezone: input.timezone,
            questionDays: input.questionDays ?? 'EVERY_DAY',
            tone: input.tone ?? 'NORMAL',
            locale: normalizeLocale(user.locale),
            memberCount: 1,
            recapAnchorDate: localDate(input.timezone),
          },
        });
        await tx.groupMember.create({ data: { groupId: g.id, userId, nickname: input.nickname, role: 'ADMIN' } });
        if (!user.displayName) await tx.user.update({ where: { id: userId }, data: { displayName: input.nickname } });
        return g;
      }),
    );
    return this.detail(group.id, userId);
  }

  // ───────────── Invite / join ─────────────

  async invitePreview(code: string, userId: string): Promise<InvitePreview> {
    const { limits } = await this.config.getPublicConfig();
    const group = await this.prisma.group.findUnique({
      where: { inviteCode: code },
      include: {
        members: {
          where: { leftAt: null },
          orderBy: { joinedAt: 'asc' },
          take: 8,
          select: { userId: true, nickname: true, user: { select: { avatarUrl: true } } },
        },
      },
    });
    if (!group || group.deletedAt) throw notFound('Invite not found');
    const mine = await this.prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId: group.id, userId } },
      select: { leftAt: true },
    });
    return {
      name: group.name,
      memberCount: group.memberCount,
      maxMembers: limits.maxMembers,
      members: group.members.map((m) => ({ userId: m.userId, nickname: m.nickname, avatarUrl: m.user.avatarUrl })),
      requireApproval: group.requireApproval,
      groupId: mine && !mine.leftAt ? group.id : null,
    };
  }

  /** Invite link → joins directly, unless the admin turned on approval for links too (PLAN §4.4). */
  async join(userId: string, input: JoinGroupRequest): Promise<JoinResult> {
    const group = await this.prisma.group.findUnique({ where: { inviteCode: input.inviteCode } });
    if (!group || group.deletedAt) throw notFound('Invite not found');

    const existing = await this.prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId: group.id, userId } },
    });
    if (existing && !existing.leftAt) return { status: 'JOINED', groupId: group.id };

    if (group.requireApproval) {
      await this.createJoinRequest(group, userId, input.nickname);
      await this.referrals.record(userId, input.referralCode, group.id);
      return { status: 'REQUESTED', groupId: group.id };
    }
    await this.addMember(group.id, userId, input.nickname);
    await this.referrals.record(userId, input.referralCode, group.id);
    return { status: 'JOINED', groupId: group.id };
  }

  /** Manual join by short group ID → always a request the admin approves. */
  async requestToJoin(userId: string, input: CreateJoinRequestRequest): Promise<JoinResult> {
    const group = await this.prisma.group.findUnique({ where: { shortId: normalizeShortId(input.shortId) } });
    if (!group || group.deletedAt) throw notFound('Group not found');
    const existing = await this.prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId: group.id, userId } },
    });
    if (existing && !existing.leftAt) throw conflict('ALREADY_MEMBER', 'Already a member');
    await this.createJoinRequest(group, userId, input.nickname);
    await this.referrals.record(userId, input.referralCode, group.id);
    return { status: 'REQUESTED', groupId: null };
  }

  async listRequests(groupId: string, userId: string): Promise<JoinRequestList> {
    await this.access.requireAdmin(groupId, userId);
    const rows = await this.prisma.joinRequest.findMany({
      where: { groupId, status: 'PENDING' },
      orderBy: { createdAt: 'asc' },
      include: { user: { select: { avatarUrl: true } } },
    });
    return {
      items: rows.map((r) => ({
        id: r.id,
        userId: r.userId,
        nickname: r.nickname,
        avatarUrl: r.user.avatarUrl,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }

  async decideRequest(groupId: string, requestId: string, adminId: string, accept: boolean): Promise<GroupDetail> {
    await this.access.requireAdmin(groupId, adminId);
    const request = await this.prisma.joinRequest.findFirst({ where: { id: requestId, groupId, status: 'PENDING' } });
    if (!request) throw notFound('Request not found');

    if (accept) {
      const existing = await this.prisma.groupMember.findUnique({
        where: { groupId_userId: { groupId, userId: request.userId } },
      });
      if (!existing || existing.leftAt) await this.addMember(groupId, request.userId, request.nickname);
    }
    await this.prisma.joinRequest.update({
      where: { id: request.id },
      data: { status: accept ? 'ACCEPTED' : 'REJECTED', decidedAt: new Date(), decidedById: adminId },
    });
    return this.detail(groupId, adminId);
  }

  // ───────────── Settings / members ─────────────

  async update(groupId: string, userId: string, input: UpdateGroupRequest): Promise<GroupDetail> {
    const { group } = await this.access.requireAdmin(groupId, userId);
    const { limits } = await this.config.getPublicConfig();
    const data: Prisma.GroupUpdateInput = {};

    if (input.name !== undefined) data.name = input.name;
    if (input.requireApproval !== undefined) data.requireApproval = input.requireApproval;
    if (input.tone !== undefined) data.tone = input.tone;

    const timeChanged =
      (input.dailyTime !== undefined && input.dailyTime !== group.dailyTime) ||
      (input.timezone !== undefined && input.timezone !== group.timezone);
    if (timeChanged) {
      const cooldownMs = limits.dailyTimeChangeCooldownDays * 86_400_000;
      if (group.dailyTimeChangedAt && Date.now() - group.dailyTimeChangedAt.getTime() < cooldownMs) {
        throw forbidden('DAILY_TIME_COOLDOWN', 'The question time can be changed once a week');
      }
      data.dailyTime = input.dailyTime ?? group.dailyTime;
      data.timezone = input.timezone ?? group.timezone;
      data.dailyTimeChangedAt = new Date();
    }

    if (input.allowAdult === true && !group.allowAdult) {
      const minors = await this.prisma.groupMember.count({ where: { groupId, leftAt: null, user: { isAdult: false } } });
      if (minors > 0) throw forbidden('ADULT_NOT_ALLOWED', 'Every member has to confirm they are 18+');
      data.allowAdult = true;
    } else if (input.allowAdult === false) {
      data.allowAdult = false;
    }

    const daysChanged = input.questionDays !== undefined && input.questionDays !== group.questionDays;
    if (daysChanged) data.questionDays = input.questionDays;

    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.group.update({ where: { id: groupId }, data });
      // An open photo challenge (PLAN §3.13) keeps closing with that day's questions.
      if (timeChanged || daysChanged) await this.photos.rescheduleOpenTx(tx, updated);
      if (!daysChanged) return;
      // Open questions now close on the next question day (e.g. Friday's → Monday after switching to WEEKDAYS).
      const open = await tx.groupQuestion.findMany({
        where: { groupId, status: { not: 'CLOSED' }, source: { notIn: ['CUSTOM', 'AI', 'QUICK'] } },
        select: { id: true, forDate: true },
      });
      for (const q of open) {
        const closesAt = zonedToUtc(nextQuestionDate(q.forDate, updated.questionDays), updated.dailyTime, updated.timezone);
        await tx.groupQuestion.update({ where: { id: q.id }, data: { closesAt } });
      }
    });
    return this.detail(groupId, userId);
  }

  async remove(groupId: string, userId: string): Promise<void> {
    await this.access.requireAdmin(groupId, userId);
    await this.prisma.group.update({ where: { id: groupId }, data: { deletedAt: new Date() } });
    // Photo challenge files (PLAN §3.13): best effort in the background; the hourly cleanup job catches the rest.
    void this.photos.deleteGroupPhotos(groupId);
  }

  async updateMyMembership(groupId: string, userId: string, input: UpdateMyMembershipRequest): Promise<GroupDetail> {
    await this.access.requireMember(groupId, userId);
    await this.prisma.groupMember.update({ where: { groupId_userId: { groupId, userId } }, data: input });
    return this.detail(groupId, userId);
  }

  /** Leave (target = me) or kick (admin). An admin who leaves hands the role to the longest-standing member. */
  async removeMember(groupId: string, actorId: string, targetId: string): Promise<{ groupDeleted: boolean }> {
    const leaving = actorId === targetId;
    const { group } = leaving ? await this.access.requireMember(groupId, actorId) : await this.access.requireAdmin(groupId, actorId);
    if (!leaving) await this.access.requireMember(groupId, targetId);

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.groupMember.update({
        where: { groupId_userId: { groupId, userId: targetId } },
        data: { leftAt: new Date(), role: 'MEMBER' },
      });
      const g = await tx.group.update({ where: { id: groupId }, data: { memberCount: { decrement: 1 } } });

      if (g.memberCount <= 0) {
        await tx.group.update({ where: { id: groupId }, data: { deletedAt: new Date() } });
        return { groupDeleted: true, memberCount: 0 };
      }
      if (group.adminId === targetId) {
        const next = await tx.groupMember.findFirstOrThrow({
          where: { groupId, leftAt: null },
          orderBy: { joinedAt: 'asc' },
        });
        await tx.groupMember.update({ where: { id: next.id }, data: { role: 'ADMIN' } });
        await tx.group.update({ where: { id: groupId }, data: { adminId: next.userId } });
      }
      return { groupDeleted: false, memberCount: g.memberCount };
    });

    this.realtime.leaveGroup(targetId, groupId);
    if (!result.groupDeleted) {
      this.realtime.toGroup(groupId, 'member:left', { groupId, userId: targetId, memberCount: result.memberCount });
    } else {
      void this.photos.deleteGroupPhotos(groupId);
    }
    return { groupDeleted: result.groupDeleted };
  }

  async transferAdmin(groupId: string, adminId: string, targetId: string): Promise<GroupDetail> {
    await this.access.requireAdmin(groupId, adminId);
    if (targetId === adminId) return this.detail(groupId, adminId);
    await this.access.requireMember(groupId, targetId);
    await this.prisma.$transaction([
      this.prisma.groupMember.update({ where: { groupId_userId: { groupId, userId: adminId } }, data: { role: 'MEMBER' } }),
      this.prisma.groupMember.update({ where: { groupId_userId: { groupId, userId: targetId } }, data: { role: 'ADMIN' } }),
      this.prisma.group.update({ where: { id: groupId }, data: { adminId: targetId } }),
    ]);
    return this.detail(groupId, adminId);
  }

  async rotateInvite(groupId: string, userId: string): Promise<GroupDetail> {
    await this.access.requireAdmin(groupId, userId);
    await this.withUniqueCodes(({ inviteCode }) =>
      this.prisma.group.update({ where: { id: groupId }, data: { inviteCode } }),
    );
    return this.detail(groupId, userId);
  }

  // ───────────── Internals ─────────────

  private async createJoinRequest(group: Group, userId: string, nickname: string): Promise<void> {
    const pending = await this.prisma.joinRequest.findFirst({ where: { groupId: group.id, userId, status: 'PENDING' } });
    if (pending) {
      await this.prisma.joinRequest.update({ where: { id: pending.id }, data: { nickname } });
      return;
    }
    await this.prisma.joinRequest.create({ data: { groupId: group.id, userId, nickname } });
    await this.push.enqueue({
      kind: 'joinRequest',
      userIds: [group.adminId],
      vars: { group: group.name, name: nickname },
      data: { type: 'joinRequest', groupId: group.id },
    });
  }

  /** Adds (or re-adds) a member; the first time a group reaches the minimum size its first question arrives right away. */
  private async addMember(groupId: string, userId: string, nickname: string): Promise<void> {
    const { limits } = await this.config.getPublicConfig();
    const memberCount = await this.prisma.$transaction(async (tx) => {
      // Conditional increment guards the 30-member cap against concurrent joins.
      const { count } = await tx.group.updateMany({
        where: { id: groupId, deletedAt: null, memberCount: { lt: limits.maxMembers } },
        data: { memberCount: { increment: 1 }, lastActivityAt: new Date() },
      });
      if (count === 0) throw conflict('GROUP_FULL', `A group can have at most ${limits.maxMembers} members`);
      await tx.groupMember.upsert({
        where: { groupId_userId: { groupId, userId } },
        create: { groupId, userId, nickname },
        update: { nickname, leftAt: null, role: 'MEMBER', joinedAt: new Date() },
      });
      await tx.user.updateMany({ where: { id: userId, displayName: null }, data: { displayName: nickname } });
      const g = await tx.group.findUniqueOrThrow({ where: { id: groupId }, select: { memberCount: true } });
      return g.memberCount;
    });
    this.realtime.toGroup(groupId, 'member:joined', { groupId, userId, nickname, memberCount });

    if (memberCount >= limits.minActiveMembers) {
      const hadDaily = await this.prisma.groupQuestion.count({ where: { groupId, slotKey: DAILY_SLOT } });
      if (hadDaily === 0) {
        try {
          await this.dispatch.dispatchGroup(groupId, new Date(), { firstQuestion: true });
        } catch (err) {
          // The worker retries within a minute once dailyTime passes; never fail the join.
          this.logger.error(`first dispatch failed for ${groupId}: ${(err as Error).message}`);
        }
      }
    }
  }

  private async withUniqueCodes<T>(fn: (codes: { inviteCode: string; shortId: string }) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn({ inviteCode: newInviteCode(), shortId: newShortId() });
      } catch (e) {
        if (!isUniqueViolation(e) || attempt >= 4) throw e;
      }
    }
  }
}

