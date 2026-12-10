import { Injectable } from '@nestjs/common';
import type { Prisma, SupportMessage as SupportMessageRow, SupportTicket as SupportTicketRow } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { RateLimitService } from '../../redis/rate-limit.service.js';
import { conflict, notFound } from '../../common/errors.js';
import type { AuthUser } from '../../auth/decorators.js';
import type {
  SupportCreateTicketRequest,
  SupportMessage,
  SupportTicket,
  SupportTicketDetail,
  SupportTicketList,
} from './support.schemas.js';

const TICKETS_PER_HOUR = 5;
const MESSAGES_PER_HOUR = 30;
const LIST_LIMIT = 100;

/** Messages the user may see: everything except internal notes. */
const VISIBLE: Prisma.SupportMessageWhereInput = { isInternal: false };
/** Support replies the user hasn't read yet. */
const UNREAD_FOR_USER: Prisma.SupportMessageWhereInput = { isInternal: false, authorType: 'ADMIN', readAt: null };

export function toSupportMessage(m: SupportMessageRow): SupportMessage {
  return {
    id: m.id,
    authorType: m.authorType,
    text: m.text,
    createdAt: m.createdAt.toISOString(),
    readAt: m.readAt?.toISOString() ?? null,
  };
}

function toTicket(t: SupportTicketRow, unreadCount: number, last: SupportMessageRow | undefined): SupportTicket {
  return {
    id: t.id,
    category: t.category,
    subject: t.subject,
    status: t.status,
    createdAt: t.createdAt.toISOString(),
    lastMessageAt: t.lastMessageAt.toISOString(),
    unreadCount,
    lastMessage: last ? toSupportMessage(last) : null,
  };
}

/**
 * App side of support (PLAN §4.11 "Moji tiketi", §10.6): the user's tickets, thread, replies.
 * Internal notes never leave the dashboard. A user reply reopens a RESOLVED / PENDING_USER ticket; CLOSED is final.
 */
@Injectable()
export class SupportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
  ) {}

  async list(userId: string): Promise<SupportTicketList> {
    const tickets = await this.prisma.supportTicket.findMany({
      where: { userId },
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
      take: LIST_LIMIT,
      include: {
        messages: { where: VISIBLE, orderBy: { createdAt: 'desc' }, take: 1 },
        _count: { select: { messages: { where: UNREAD_FOR_USER } } },
      },
    });
    const items = tickets.map((t) => toTicket(t, t._count.messages, t.messages[0]));
    return { items, unreadTotal: items.reduce((s, t) => s + t.unreadCount, 0) };
  }

  async create(auth: AuthUser, input: SupportCreateTicketRequest): Promise<SupportTicketDetail> {
    await this.rateLimit.hit(`support:ticket:${auth.userId}`, TICKETS_PER_HOUR, 3600);
    if (input.groupId) {
      const member = await this.prisma.groupMember.count({
        where: { groupId: input.groupId, userId: auth.userId, leftAt: null },
      });
      if (!member) throw notFound('Group not found');
    }
    // App version + platform of the device the access token belongs to (like /me/devices).
    const device = auth.deviceId
      ? await this.prisma.device.findFirst({
          where: { id: auth.deviceId, userId: auth.userId },
          select: { platform: true, appVersion: true },
        })
      : null;

    const ticket = await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const created = await tx.supportTicket.create({
        data: {
          userId: auth.userId,
          category: input.category,
          subject: input.subject,
          contactEmail: input.contactEmail,
          groupId: input.groupId,
          refType: input.refType,
          refId: input.refId,
          deviceInfo: input.deviceInfo as Prisma.InputJsonValue | undefined,
          appVersion: device?.appVersion ?? null,
          platform: device?.platform ?? null,
          lastMessageAt: now,
        },
      });
      await tx.supportMessage.create({
        data: { ticketId: created.id, authorType: 'USER', authorId: auth.userId, text: input.text, createdAt: now },
      });
      return created;
    });
    return this.detail(auth.userId, ticket.id);
  }

  async detail(userId: string, ticketId: string): Promise<SupportTicketDetail> {
    const t = await this.prisma.supportTicket.findFirst({
      where: { id: ticketId, userId },
      include: { messages: { where: VISIBLE, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
    });
    if (!t) throw notFound('Ticket not found');
    const unread = t.messages.filter((m) => m.authorType === 'ADMIN' && !m.readAt).length;
    return {
      ticket: toTicket(t, unread, t.messages.at(-1)),
      groupId: t.groupId,
      refType: t.refType,
      refId: t.refId,
      messages: t.messages.map(toSupportMessage),
    };
  }

  async reply(userId: string, ticketId: string, text: string): Promise<SupportMessage> {
    await this.rateLimit.hit(`support:msg:${userId}`, MESSAGES_PER_HOUR, 3600);
    const message = await this.prisma.$transaction(async (tx) => {
      const [t] = await tx.$queryRaw<{ status: string }[]>`
        SELECT "status"::text AS "status" FROM "SupportTicket" WHERE id = ${ticketId}::uuid AND "userId" = ${userId}::uuid FOR UPDATE`;
      if (!t) throw notFound('Ticket not found');
      if (t.status === 'CLOSED') throw conflict('INVALID_STATE', 'Ticket is closed');
      const now = new Date();
      const created = await tx.supportMessage.create({
        data: { ticketId, authorType: 'USER', authorId: userId, text, createdAt: now },
      });
      await tx.supportTicket.update({ where: { id: ticketId }, data: { status: 'OPEN', lastMessageAt: now } });
      return created;
    });
    return toSupportMessage(message);
  }

  async markRead(userId: string, ticketId: string): Promise<void> {
    const t = await this.prisma.supportTicket.findFirst({ where: { id: ticketId, userId }, select: { id: true } });
    if (!t) throw notFound('Ticket not found');
    await this.prisma.supportMessage.updateMany({ where: { ticketId, ...UNREAD_FOR_USER }, data: { readAt: new Date() } });
  }
}
