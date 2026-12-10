import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { PushQueue } from '../../push/push.queue.js';
import { RealtimeEmitter } from '../../realtime/realtime.emitter.js';
import { AccountDeletionService } from '../../me/account-deletion.service.js';
import { StorageService } from '../../storage/storage.service.js';
import { CoinsService } from '../../economy/coins.service.js';
import { PremiumService } from '../../economy/premium.service.js';
import { conflict, notFound } from '../../common/errors.js';
import { FINANCE_ROLES, type AuthAdmin } from '../core/admin-auth.js';
import { AuditService } from '../core/audit.service.js';
import type {
  AdminAdjustCoinsRequest,
  AdminCoinsResult,
  AdminReportBrief,
  AdminUserDetail,
  AdminUserPage,
  AdminUserStatus,
  AdminUsersQuery,
} from './admin-users.schemas.js';

type Tx = Prisma.TransactionClient;
/** Work to run after the DB transaction committed (socket events). */
export type AfterCommit = () => void | Promise<void>;

export const isUuid = (s: string) => z.uuid().safeParse(s).success;
export const iso = (d: Date) => d.toISOString();
export const isoOrNull = (d: Date | null | undefined) => d?.toISOString() ?? null;

export function userStatus(u: { bannedAt: Date | null; deletedAt: Date | null }): AdminUserStatus {
  return u.deletedAt ? 'deleted' : u.bannedAt ? 'banned' : 'active';
}

export const canSeeFinance = (admin: AuthAdmin) => FINANCE_ROLES.includes(admin.role);

export const reportBriefInclude = { reporter: { select: { id: true, displayName: true } } } as const;
type ReportWithReporter = Prisma.ReportGetPayload<{ include: typeof reportBriefInclude }>;

export function toReportBrief(r: ReportWithReporter): AdminReportBrief {
  return {
    id: r.id,
    targetType: r.targetType,
    targetId: r.targetId,
    reason: r.reason,
    status: r.status,
    reporter: { id: r.reporter.id, displayName: r.reporter.displayName },
    createdAt: iso(r.createdAt),
    resolvedAt: isoOrNull(r.resolvedAt),
  };
}

/** Dashboard users (PLAN §10.2): table, detail, coins / premium / ban / delete / push. Every write is audited. */
@Injectable()
export class AdminUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly coins: CoinsService,
    private readonly premium: PremiumService,
    private readonly push: PushQueue,
    private readonly realtime: RealtimeEmitter,
    private readonly deletion: AccountDeletionService,
    private readonly storage: StorageService,
  ) {}

  // ───────────── Read ─────────────

  async list(q: AdminUsersQuery, admin: AuthAdmin): Promise<AdminUserPage> {
    const and: Prisma.UserWhereInput[] = [];
    if (q.q) {
      const or: Prisma.UserWhereInput[] = [
        { displayName: { contains: q.q, mode: 'insensitive' } },
        { referralCode: { equals: q.q, mode: 'insensitive' } },
        { memberships: { some: { nickname: { contains: q.q, mode: 'insensitive' } } } },
      ];
      if (isUuid(q.q)) or.unshift({ id: q.q });
      and.push({ OR: or });
    }
    if (q.status === 'active') and.push({ bannedAt: null, deletedAt: null });
    if (q.status === 'banned') and.push({ bannedAt: { not: null }, deletedAt: null });
    if (q.status === 'deleted') and.push({ deletedAt: { not: null } });
    if (q.premium) and.push({ isPremium: q.premium === 'true' });
    if (q.platform) and.push({ devices: { some: { platform: q.platform } } });
    const where: Prisma.UserWhereInput = and.length ? { AND: and } : {};

    const orderBy: Prisma.UserOrderByWithRelationInput[] =
      q.sort === 'lastSeenAt'
        ? [{ lastSeenAt: { sort: q.order, nulls: 'last' } }, { id: q.order }]
        : q.sort === 'coinBalance'
          ? [{ coinBalance: q.order }, { id: q.order }]
          : [{ createdAt: q.order }, { id: q.order }];

    const [total, users] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        orderBy,
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: {
          devices: { select: { platform: true } },
          memberships: { where: { leftAt: null }, select: { nickname: true }, orderBy: { joinedAt: 'desc' }, take: 3 },
          _count: { select: { memberships: { where: { leftAt: null, group: { deletedAt: null } } } } },
        },
      }),
    ]);
    const spent = canSeeFinance(admin) ? await this.spentByUser(users.map((u) => u.id)) : null;

    return {
      items: users.map((u) => ({
        id: u.id,
        displayName: u.displayName,
        nicknames: [...new Set(u.memberships.map((m) => m.nickname))],
        platforms: [...new Set(u.devices.map((d) => d.platform))],
        locale: u.locale,
        createdAt: iso(u.createdAt),
        lastSeenAt: isoOrNull(u.lastSeenAt),
        groupsCount: u._count.memberships,
        coinBalance: u.coinBalance,
        isPremium: u.isPremium,
        totalSpentUsd: spent ? (spent.get(u.id) ?? 0) : null,
        status: userStatus(u),
      })),
      total,
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  async detail(id: string, admin: AuthAdmin): Promise<AdminUserDetail> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: {
        identities: { select: { provider: true } },
        devices: { orderBy: { lastSeenAt: 'desc' } },
        memberships: {
          orderBy: { joinedAt: 'desc' },
          include: { group: { select: { id: true, name: true, deletedAt: true } } },
        },
        entitlements: { orderBy: { grantedAt: 'desc' } },
        referredBy: { select: { id: true, displayName: true } },
      },
    });
    if (!user) throw notFound('User not found');
    const finance = canSeeFinance(admin);

    const reportedMessageIds = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT r.id FROM "Report" r JOIN "Message" m ON r."targetType" = 'MESSAGE' AND m.id::text = r."targetId"
      WHERE m."userId" = ${id}::uuid
      UNION ALL
      SELECT r.id FROM "Report" r JOIN "PhotoSubmission" p ON r."targetType" = 'PHOTO' AND p.id::text = r."targetId"
      WHERE p."userId" = ${id}::uuid
      UNION ALL
      SELECT r.id FROM "Report" r JOIN "Answer" a ON r."targetType" = 'ANSWER' AND a.id::text = r."targetId"
      WHERE a."userId" = ${id}::uuid`;

    const [ledger, purchases, tickets, reportsBy, reportsAgainst, invited, spent] = await Promise.all([
      this.prisma.coinTransaction.findMany({ where: { userId: id }, orderBy: { createdAt: 'desc' }, take: 50 }),
      finance ? this.prisma.purchase.findMany({ where: { userId: id }, orderBy: { createdAt: 'desc' }, take: 100 }) : null,
      this.prisma.supportTicket.findMany({ where: { userId: id }, orderBy: { lastMessageAt: 'desc' }, take: 50 }),
      this.prisma.report.findMany({
        where: { reporterId: id },
        include: reportBriefInclude,
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      this.prisma.report.findMany({
        where: { OR: [{ targetType: 'USER', targetId: id }, { id: { in: reportedMessageIds.map((r) => r.id) } }] },
        include: reportBriefInclude,
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      this.prisma.referral.findMany({
        where: { inviterId: id },
        include: { invitee: { select: { id: true, displayName: true } } },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      finance ? this.spentByUser([id]) : null,
    ]);

    return {
      profile: {
        id: user.id,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        locale: user.locale,
        timezone: user.timezone,
        isAdult: user.isAdult,
        coinBalance: user.coinBalance,
        totalCoinsEarned: user.totalCoinsEarned,
        isPremium: user.isPremium,
        premiumSource: user.premiumSource,
        referralCode: user.referralCode,
        linkedProviders: [...new Set(user.identities.map((i) => i.provider))],
        createdAt: iso(user.createdAt),
        lastSeenAt: isoOrNull(user.lastSeenAt),
        bannedAt: isoOrNull(user.bannedAt),
        deletedAt: isoOrNull(user.deletedAt),
        status: userStatus(user),
      },
      totalSpentUsd: spent ? (spent.get(id) ?? 0) : null,
      // Never push tokens — only whether the device can receive pushes.
      devices: user.devices.map((d) => ({
        id: d.id,
        platform: d.platform,
        appVersion: d.appVersion,
        locale: d.locale,
        hasPushToken: !!d.pushToken,
        createdAt: iso(d.createdAt),
        lastSeenAt: iso(d.lastSeenAt),
      })),
      groups: user.memberships.map((m) => ({
        id: m.group.id,
        name: m.group.name,
        nickname: m.nickname,
        role: m.role,
        streak: m.streak,
        bestStreak: m.bestStreak,
        joinedAt: iso(m.joinedAt),
        leftAt: isoOrNull(m.leftAt),
        groupDeleted: !!m.group.deletedAt,
      })),
      entitlements: user.entitlements.map((e) => ({
        id: e.id,
        type: e.type,
        source: e.source,
        groupId: e.groupId,
        grantedAt: iso(e.grantedAt),
        revokedAt: isoOrNull(e.revokedAt),
      })),
      coinLedger: ledger.map((t) => ({
        id: t.id,
        amount: t.amount,
        reason: t.reason,
        refType: t.refType,
        refId: t.refId,
        balanceAfter: t.balanceAfter,
        createdAt: iso(t.createdAt),
      })),
      purchases:
        purchases?.map((p) => ({
          id: p.id,
          store: p.store,
          productId: p.productId,
          productType: p.productType,
          groupId: p.groupId,
          priceAmount: p.priceAmount?.toNumber() ?? null,
          currency: p.currency,
          priceUsd: p.priceUsd?.toNumber() ?? null,
          country: p.country,
          status: p.status,
          createdAt: iso(p.createdAt),
          refundedAt: isoOrNull(p.refundedAt),
        })) ?? null,
      tickets: tickets.map((t) => ({
        id: t.id,
        subject: t.subject,
        category: t.category,
        status: t.status,
        createdAt: iso(t.createdAt),
        lastMessageAt: iso(t.lastMessageAt),
      })),
      reportsBy: reportsBy.map(toReportBrief),
      reportsAgainst: reportsAgainst.map(toReportBrief),
      referrals: {
        invitedBy: user.referredBy ? { id: user.referredBy.id, displayName: user.referredBy.displayName } : null,
        invited: invited.map((r) => ({
          user: { id: r.invitee.id, displayName: r.invitee.displayName },
          createdAt: iso(r.createdAt),
          qualifiedAt: isoOrNull(r.qualifiedAt),
          rewardedAt: isoOrNull(r.rewardedAt),
        })),
      },
    };
  }

  // ───────────── Actions ─────────────

  async adjustCoins(id: string, input: AdminAdjustCoinsRequest, admin: AuthAdmin): Promise<AdminCoinsResult> {
    const user = await this.requireUser(id);
    if (user.deletedAt) throw conflict('INVALID_STATE', 'The account is deleted');
    const result = await this.prisma.$transaction(async (tx) => {
      const r = await this.coins.apply(tx, {
        userId: id,
        amount: input.amount,
        reason: 'ADMIN_ADJUSTMENT',
        refType: 'admin',
        refId: admin.adminId,
        idempotencyKey: `admin:${id}:${input.idempotencyKey}`,
        allowNegative: input.allowNegative ?? false,
      });
      if (r.applied) {
        await this.audit.log(
          admin.adminId,
          'coins.adjust',
          'user',
          id,
          { amount: input.amount, reason: input.reason, balanceAfter: r.balance, allowNegative: input.allowNegative ?? false },
          tx,
        );
      }
      return r;
    });
    this.coins.notify(id, result, 'ADMIN_ADJUSTMENT');
    return result;
  }

  async setPremium(id: string, grant: boolean, admin: AuthAdmin): Promise<AdminUserDetail> {
    const user = await this.requireUser(id);
    if (user.deletedAt) throw conflict('INVALID_STATE', 'The account is deleted');
    const isPremium = await this.prisma.$transaction(async (tx) => {
      let changed: boolean;
      if (grant) {
        changed = await this.premium.grantProfile(tx, id, 'ADMIN');
      } else {
        changed = user.isPremium;
        await this.premium.revoke(tx, { userId: id, type: 'PREMIUM_PROFILE' });
      }
      const after = await tx.user.findUniqueOrThrow({ where: { id }, select: { isPremium: true } });
      await this.audit.log(admin.adminId, grant ? 'user.premium.grant' : 'user.premium.revoke', 'user', id, { changed }, tx);
      return after.isPremium;
    });
    if (isPremium !== user.isPremium) {
      this.realtime.toUser(id, 'premium:updated', { scope: 'PROFILE', groupId: null, isPremium });
    }
    return this.detail(id, admin);
  }

  async ban(id: string, reason: string, admin: AuthAdmin): Promise<AdminUserDetail> {
    const user = await this.requireUser(id);
    if (user.deletedAt) throw conflict('INVALID_STATE', 'The account is deleted');
    if (user.bannedAt) throw conflict('INVALID_STATE', 'The user is already banned');
    await this.prisma.$transaction((tx) => this.banTx(tx, id, admin.adminId, { reason }));
    return this.detail(id, admin);
  }

  async unban(id: string, admin: AuthAdmin): Promise<AdminUserDetail> {
    const user = await this.requireUser(id);
    if (!user.bannedAt) throw conflict('INVALID_STATE', 'The user is not banned');
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id }, data: { bannedAt: null } });
      await this.audit.log(admin.adminId, 'user.unban', 'user', id, { bannedAt: iso(user.bannedAt!) }, tx);
    });
    return this.detail(id, admin);
  }

  async remove(id: string, admin: AuthAdmin): Promise<AdminUserDetail> {
    const user = await this.requireUser(id);
    if (user.deletedAt) throw conflict('INVALID_STATE', 'The account is already deleted');
    const effects = await this.prisma.$transaction((tx) => this.softDeleteTx(tx, id, admin.adminId, {}));
    for (const run of effects) await run();
    return this.detail(id, admin);
  }

  async sendPush(id: string, title: string, body: string, admin: AuthAdmin): Promise<{ ok: true }> {
    const user = await this.requireUser(id);
    if (user.deletedAt) throw conflict('INVALID_STATE', 'The account is deleted');
    await this.push.enqueue({ kind: 'broadcast', userIds: [id], vars: { group: title, text: body }, data: { type: 'broadcast' } });
    await this.audit.log(admin.adminId, 'user.push', 'user', id, { title, body });
    return { ok: true };
  }

  // ───────────── Building blocks (also used by moderation) ─────────────

  /** Ban + revoke all refresh tokens (the app's auth refuses banned users with USER_BANNED). false = already banned. */
  async banTx(tx: Tx, userId: string, adminId: string, diff: Record<string, unknown>): Promise<boolean> {
    const now = new Date();
    const res = await tx.user.updateMany({ where: { id: userId, bannedAt: null, deletedAt: null }, data: { bannedAt: now } });
    if (res.count === 0) return false;
    const revoked = await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
    await this.audit.log(adminId, 'user.ban', 'user', userId, { ...diff, revokedTokens: revoked.count }, tx);
    return true;
  }

  /**
   * Soft delete (PLAN §14.1): deletedAt + anonymised profile, tokens revoked, push tokens and sign-in links removed,
   * and the user leaves every group like the app's "leave" (memberCount, admin hand-over to the longest-standing
   * member, an empty group is deleted). Returns socket events to emit after commit. No-op when already deleted.
   */
  async softDeleteTx(tx: Tx, userId: string, adminId: string, diff: Record<string, unknown>): Promise<AfterCommit[]> {
    const res = await this.deletion.deleteTx(tx, userId);
    if (!res.deleted) return [];
    await this.audit.log(
      adminId,
      'user.delete',
      'user',
      userId,
      { ...diff, leftGroups: res.leftGroups, revokedTokens: res.revokedTokens },
      tx,
    );
    return [...res.effects, () => this.storage.deleteByUrl(res.avatarUrl)];
  }

  private async requireUser(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, bannedAt: true, deletedAt: true, isPremium: true },
    });
    if (!user) throw notFound('User not found');
    return user;
  }

  private async spentByUser(userIds: string[]): Promise<Map<string, number>> {
    if (userIds.length === 0) return new Map();
    const rows = await this.prisma.purchase.groupBy({
      by: ['userId'],
      where: { userId: { in: userIds }, status: 'COMPLETED' },
      _sum: { priceUsd: true },
    });
    return new Map(rows.map((r) => [r.userId, r._sum.priceUsd?.toNumber() ?? 0]));
  }
}
