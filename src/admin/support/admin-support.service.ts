import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Prisma, SavedReply, SupportMessage as SupportMessageRow } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { PushQueue } from '../../push/push.queue.js';
import { RealtimeEmitter } from '../../realtime/realtime.emitter.js';
import { badRequest, notFound } from '../../common/errors.js';
import { AuditService } from '../core/audit.service.js';
import { FINANCE_ROLES, type AuthAdmin } from '../core/admin-auth.js';
import {
  TICKET_STATUSES,
  type AdminSavedReply,
  type AdminSavedReplyList,
  type AdminSavedReplyRequest,
  type AdminSupportMessage,
  type AdminSupportReplyRequest,
  type AdminSupportTicket,
  type AdminSupportTicketDetail,
  type AdminSupportTicketPage,
  type AdminSupportUserPanel,
  type AdminUpdateSavedReplyRequest,
  type AdminUpdateTicketRequest,
  type TicketInboxQuery,
} from './support.schemas.js';

/**
 * "Unread" for support = USER messages with readAt null. An admin opening the ticket (GET detail) or replying
 * (public reply or internal note) marks them read — i.e. unread = user messages since the last admin read/reply.
 */
const UNREAD_FOR_ADMIN: Prisma.SupportMessageWhereInput = { authorType: 'USER', readAt: null };

const ticketInclude = {
  user: { select: { displayName: true } },
  assignedAdmin: { select: { email: true } },
  messages: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 },
  _count: { select: { messages: { where: UNREAD_FOR_ADMIN } } },
} satisfies Prisma.SupportTicketInclude;

type TicketRow = Prisma.SupportTicketGetPayload<{ include: typeof ticketInclude }>;

const isUuid = (s: string) => z.uuid().safeParse(s).success;

function toSavedReply(r: SavedReply): AdminSavedReply {
  return { id: r.id, title: r.title, body: r.body, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString() };
}

/** Support inbox + ticket screen + saved replies for the dashboard (PLAN §10.6). Every write is audited. */
@Injectable()
export class AdminSupportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly push: PushQueue,
    private readonly realtime: RealtimeEmitter,
  ) {}

  // ───────────────────────────── Inbox ─────────────────────────────

  async inbox(q: TicketInboxQuery): Promise<AdminSupportTicketPage> {
    const and: Prisma.SupportTicketWhereInput[] = [];
    if (q.status) and.push({ status: q.status });
    if (q.category) and.push({ category: q.category });
    if (q.platform) and.push({ platform: q.platform });
    if (q.priority) and.push({ priority: q.priority });
    if (q.assignedAdminId) and.push({ assignedAdminId: q.assignedAdminId });
    if (q.unassigned === true) and.push({ assignedAdminId: null });
    if (q.unassigned === false) and.push({ assignedAdminId: { not: null } });
    if (q.q) {
      const or: Prisma.SupportTicketWhereInput[] = [
        { subject: { contains: q.q, mode: 'insensitive' } },
        { contactEmail: { contains: q.q, mode: 'insensitive' } },
        { user: { displayName: { contains: q.q, mode: 'insensitive' } } },
      ];
      if (isUuid(q.q)) or.push({ id: q.q }, { userId: q.q });
      and.push({ OR: or });
    }
    const where: Prisma.SupportTicketWhereInput = and.length ? { AND: and } : {};
    const [field, dir] = q.sort.split('_') as ['lastMessageAt' | 'createdAt', 'asc' | 'desc'];

    const [total, rows, counts] = await Promise.all([
      this.prisma.supportTicket.count({ where }),
      this.prisma.supportTicket.findMany({
        where,
        orderBy: [{ [field]: dir }, { id: dir }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: ticketInclude,
      }),
      this.prisma.supportTicket.groupBy({ by: ['status'], _count: { _all: true } }),
    ]);
    const statusCounts = Object.fromEntries(TICKET_STATUSES.map((s) => [s, 0])) as AdminSupportTicketPage['statusCounts'];
    for (const c of counts) statusCounts[c.status] = c._count._all;
    const emails = await this.adminEmails(rows.flatMap((r) => r.messages));
    return {
      items: rows.map((r) => this.toTicket(r, emails)),
      page: q.page,
      pageSize: q.pageSize,
      total,
      statusCounts,
    };
  }

  // ───────────────────────────── Ticket ─────────────────────────────

  /** Thread incl. internal notes + side panel. Opening the ticket marks the user's messages as seen. */
  async detail(admin: AuthAdmin, ticketId: string): Promise<AdminSupportTicketDetail> {
    await this.prisma.supportMessage.updateMany({
      where: { ticketId, ...UNREAD_FOR_ADMIN },
      data: { readAt: new Date() },
    });
    const t = await this.prisma.supportTicket.findUnique({
      where: { id: ticketId },
      include: {
        ...ticketInclude,
        group: { select: { id: true, name: true } },
      },
    });
    if (!t) throw notFound('Ticket not found');
    const messages = await this.prisma.supportMessage.findMany({
      where: { ticketId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const emails = await this.adminEmails(messages);
    return {
      ticket: this.toTicket(t, emails),
      deviceInfo: (t.deviceInfo as Record<string, unknown> | null) ?? null,
      group: t.group,
      refType: t.refType,
      refId: t.refId,
      messages: messages.map((m) => this.toMessage(m, emails)),
      user: t.userId ? await this.userPanel(t.userId, t.id, FINANCE_ROLES.includes(admin.role)) : null,
    };
  }

  async reply(admin: AuthAdmin, ticketId: string, input: AdminSupportReplyRequest): Promise<AdminSupportMessage> {
    const { message, userId } = await this.prisma.$transaction(async (tx) => {
      const [t] = await tx.$queryRaw<{ userId: string | null; status: string }[]>`
        SELECT "userId"::text AS "userId", "status"::text AS "status" FROM "SupportTicket" WHERE id = ${ticketId}::uuid FOR UPDATE`;
      if (!t) throw notFound('Ticket not found');
      const now = new Date();
      const created = await tx.supportMessage.create({
        data: {
          ticketId,
          authorType: 'ADMIN',
          authorId: admin.adminId,
          text: input.text,
          isInternal: input.internal,
          createdAt: now,
        },
      });
      // Replying (or noting) means support has seen everything the user wrote so far.
      await tx.supportMessage.updateMany({
        where: { ticketId, ...UNREAD_FOR_ADMIN, createdAt: { lte: now } },
        data: { readAt: now },
      });
      if (!input.internal) {
        // Internal notes don't bump lastMessageAt (the user's ticket list sorts by it) nor the status.
        await tx.supportTicket.update({ where: { id: ticketId }, data: { status: 'PENDING_USER', lastMessageAt: now } });
      }
      await this.audit.log(
        admin.adminId,
        input.internal ? 'support.note' : 'support.reply',
        'supportTicket',
        ticketId,
        { messageId: created.id, ...(input.internal ? {} : { statusBefore: t.status, statusAfter: 'PENDING_USER' }) },
        tx,
      );
      return { message: created, userId: t.userId };
    });

    if (!input.internal && userId) {
      await this.push.enqueue({
        kind: 'supportReply',
        userIds: [userId],
        vars: {},
        data: { type: 'support', ticketId },
      });
      this.realtime.toUser(userId, 'support:reply', { ticketId, messageId: message.id });
    }
    return this.toMessage(message, new Map([[admin.adminId, admin.email]]));
  }

  async update(admin: AuthAdmin, ticketId: string, input: AdminUpdateTicketRequest): Promise<AdminSupportTicket> {
    const before = await this.prisma.supportTicket.findUnique({
      where: { id: ticketId },
      select: { status: true, priority: true, assignedAdminId: true },
    });
    if (!before) throw notFound('Ticket not found');
    if (input.assignedAdminId) {
      const assignee = await this.prisma.adminUser.findUnique({
        where: { id: input.assignedAdminId },
        select: { disabledAt: true },
      });
      if (!assignee || assignee.disabledAt) throw badRequest('INVALID_CHOICE', 'Unknown or disabled admin');
    }
    const data: Prisma.SupportTicketUncheckedUpdateInput = {};
    if (input.status !== undefined) data.status = input.status;
    if (input.priority !== undefined) data.priority = input.priority;
    if (input.assignedAdminId !== undefined) data.assignedAdminId = input.assignedAdminId;

    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.supportTicket.update({ where: { id: ticketId }, data });
      const changes = Object.fromEntries(
        (Object.keys(data) as (keyof typeof before)[]).map((k) => [k, { from: before[k], to: updated[k] }]),
      );
      await this.audit.log(admin.adminId, 'support.update', 'supportTicket', ticketId, changes, tx);
    });
    // Relations are loaded outside the transaction (Prisma loads them with parallel queries).
    const t = await this.prisma.supportTicket.findUniqueOrThrow({ where: { id: ticketId }, include: ticketInclude });
    return this.toTicket(t, await this.adminEmails(t.messages));
  }

  // ───────────────────────────── Saved replies ─────────────────────────────

  async listSavedReplies(): Promise<AdminSavedReplyList> {
    const rows = await this.prisma.savedReply.findMany({ orderBy: [{ title: 'asc' }, { id: 'asc' }] });
    return { items: rows.map(toSavedReply) };
  }

  async createSavedReply(admin: AuthAdmin, input: AdminSavedReplyRequest): Promise<AdminSavedReply> {
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.savedReply.create({ data: input });
      await this.audit.log(admin.adminId, 'savedReply.create', 'savedReply', r.id, { title: r.title }, tx);
      return toSavedReply(r);
    });
  }

  async updateSavedReply(admin: AuthAdmin, id: string, input: AdminUpdateSavedReplyRequest): Promise<AdminSavedReply> {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.savedReply.findUnique({ where: { id } });
      if (!before) throw notFound('Saved reply not found');
      const r = await tx.savedReply.update({ where: { id }, data: input });
      await this.audit.log(
        admin.adminId,
        'savedReply.update',
        'savedReply',
        id,
        { before: { title: before.title, body: before.body }, after: { title: r.title, body: r.body } },
        tx,
      );
      return toSavedReply(r);
    });
  }

  async deleteSavedReply(admin: AuthAdmin, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.savedReply.findUnique({ where: { id } });
      if (!before) throw notFound('Saved reply not found');
      await tx.savedReply.delete({ where: { id } });
      await this.audit.log(admin.adminId, 'savedReply.delete', 'savedReply', id, { title: before.title, body: before.body }, tx);
    });
  }

  // ───────────────────────────── Helpers ─────────────────────────────

  private async userPanel(userId: string, ticketId: string, withMoney: boolean): Promise<AdminSupportUserPanel | null> {
    const [user, memberships, tickets, purchases] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        include: { devices: { orderBy: { lastSeenAt: 'desc' }, take: 5 } },
      }),
      this.prisma.groupMember.findMany({
        where: { userId, leftAt: null, group: { deletedAt: null } },
        orderBy: { joinedAt: 'desc' },
        take: 20,
        include: { group: { select: { id: true, name: true, adminId: true, memberCount: true, isPremium: true } } },
      }),
      this.prisma.supportTicket.findMany({
        where: { userId, id: { not: ticketId } },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: { id: true, subject: true, category: true, status: true, createdAt: true },
      }),
      withMoney
        ? this.prisma.purchase.groupBy({ by: ['status'], where: { userId }, _count: { _all: true }, _sum: { priceUsd: true } })
        : Promise.resolve(null),
    ]);
    if (!user) return null;
    let purchaseSummary: AdminSupportUserPanel['purchases'] = null;
    if (purchases) {
      const completed = purchases.find((p) => p.status === 'COMPLETED');
      const refunded = purchases.find((p) => p.status === 'REFUNDED');
      purchaseSummary = {
        count: (completed?._count._all ?? 0) + (refunded?._count._all ?? 0),
        /** Kept revenue: completed purchases only (refunded ones were paid back). */
        totalUsd: Math.round(Number(completed?._sum.priceUsd?.toString() ?? 0) * 100) / 100,
        refunded: refunded?._count._all ?? 0,
      };
    }
    return {
      id: user.id,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      locale: user.locale,
      createdAt: user.createdAt.toISOString(),
      lastSeenAt: user.lastSeenAt?.toISOString() ?? null,
      bannedAt: user.bannedAt?.toISOString() ?? null,
      deletedAt: user.deletedAt?.toISOString() ?? null,
      isPremium: user.isPremium,
      coinBalance: user.coinBalance,
      devices: user.devices.map((d) => ({
        platform: d.platform,
        appVersion: d.appVersion,
        lastSeenAt: d.lastSeenAt.toISOString(),
      })),
      groups: memberships.map((m) => ({
        id: m.group.id,
        name: m.group.name,
        nickname: m.nickname,
        isAdmin: m.group.adminId === userId,
        memberCount: m.group.memberCount,
        isPremium: m.group.isPremium,
      })),
      purchases: purchaseSummary,
      recentTickets: tickets.map((t) => ({ ...t, createdAt: t.createdAt.toISOString() })),
    };
  }

  private async adminEmails(messages: SupportMessageRow[]): Promise<Map<string, string>> {
    const ids = [...new Set(messages.filter((m) => m.authorType === 'ADMIN' && m.authorId).map((m) => m.authorId!))];
    if (!ids.length) return new Map();
    const admins = await this.prisma.adminUser.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } });
    return new Map(admins.map((a) => [a.id, a.email]));
  }

  private toMessage(m: SupportMessageRow, emails: Map<string, string>): AdminSupportMessage {
    return {
      id: m.id,
      authorType: m.authorType,
      authorId: m.authorId,
      authorEmail: m.authorType === 'ADMIN' && m.authorId ? (emails.get(m.authorId) ?? null) : null,
      text: m.text,
      internal: m.isInternal,
      createdAt: m.createdAt.toISOString(),
      readAt: m.readAt?.toISOString() ?? null,
    };
  }

  private toTicket(t: TicketRow, emails: Map<string, string>): AdminSupportTicket {
    const last = t.messages[0];
    return {
      id: t.id,
      category: t.category,
      subject: t.subject,
      status: t.status,
      priority: t.priority,
      userId: t.userId,
      userDisplayName: t.user?.displayName ?? null,
      contactEmail: t.contactEmail,
      platform: t.platform,
      appVersion: t.appVersion,
      assignedAdminId: t.assignedAdminId,
      assignedAdminEmail: t.assignedAdmin?.email ?? null,
      createdAt: t.createdAt.toISOString(),
      lastMessageAt: t.lastMessageAt.toISOString(),
      unreadCount: t._count.messages,
      lastMessage: last ? this.toMessage(last, emails) : null,
    };
  }
}
