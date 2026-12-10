import { Injectable } from '@nestjs/common';
import type { Broadcast, Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../core/audit.service.js';
import { badRequest, conflict, notFound } from '../../common/errors.js';
import { BroadcastsService } from './broadcasts.service.js';
import type {
  AdminBroadcast,
  AdminBroadcastAudience,
  AdminBroadcastPage,
  BroadcastListQuery,
  CreateBroadcastRequest,
  UpdateBroadcastRequest,
} from './admin-ops.schemas.js';

/** Push broadcasts in the dashboard (PLAN §10.8): list, create (draft or scheduled), edit / send now / delete unsent. */
@Injectable()
export class AdminBroadcastsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly broadcasts: BroadcastsService,
  ) {}

  async list(query: BroadcastListQuery): Promise<AdminBroadcastPage> {
    const where: Prisma.BroadcastWhereInput =
      query.status === 'SENT'
        ? { sentAt: { not: null } }
        : query.status === 'SCHEDULED'
          ? { sentAt: null, scheduledAt: { not: null } }
          : query.status === 'DRAFT'
            ? { sentAt: null, scheduledAt: null }
            : {};
    const [rows, total] = await Promise.all([
      this.prisma.broadcast.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.broadcast.count({ where }),
    ]);
    return { items: rows.map(dto), total, page: query.page, pageSize: query.pageSize };
  }

  async get(id: string): Promise<AdminBroadcast> {
    const b = await this.prisma.broadcast.findUnique({ where: { id } });
    if (!b) throw notFound('Broadcast not found');
    return dto(b);
  }

  async create(adminId: string, input: CreateBroadcastRequest): Promise<AdminBroadcast> {
    const scheduledAt = input.scheduledAt ? new Date(input.scheduledAt) : null;
    if (scheduledAt && scheduledAt.getTime() < Date.now() - 60_000) throw badRequest('INVALID_CHOICE', 'scheduledAt is in the past');
    const row = await this.prisma.$transaction(async (tx) => {
      const b = await tx.broadcast.create({
        data: { title: input.title, body: input.body, audience: input.audience as Prisma.InputJsonValue, scheduledAt },
      });
      await this.audit.log(adminId, 'broadcast.create', 'broadcast', b.id, { title: b.title, audience: input.audience, scheduledAt: input.scheduledAt ?? null }, tx);
      return b;
    });
    return dto(row);
  }

  /** Only while unsent; the conditional update loses cleanly against the worker sending it at the same moment. */
  async update(adminId: string, id: string, input: UpdateBroadcastRequest): Promise<AdminBroadcast> {
    const scheduledAt = input.scheduledAt === undefined ? undefined : input.scheduledAt ? new Date(input.scheduledAt) : null;
    if (scheduledAt && scheduledAt.getTime() < Date.now() - 60_000) throw badRequest('INVALID_CHOICE', 'scheduledAt is in the past');
    const row = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.broadcast.findUnique({ where: { id }, select: { id: true } });
      if (!existing) throw notFound('Broadcast not found');
      const r = await tx.broadcast.updateMany({
        where: { id, sentAt: null },
        data: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.body !== undefined ? { body: input.body } : {}),
          ...(input.audience !== undefined ? { audience: input.audience as Prisma.InputJsonValue } : {}),
          ...(scheduledAt !== undefined ? { scheduledAt } : {}),
        },
      });
      if (r.count === 0) throw conflict('INVALID_STATE', 'A sent broadcast cannot be edited');
      await this.audit.log(adminId, 'broadcast.update', 'broadcast', id, { ...input }, tx);
      return tx.broadcast.findUniqueOrThrow({ where: { id } });
    });
    return dto(row);
  }

  async sendNow(adminId: string, id: string): Promise<AdminBroadcast> {
    const existing = await this.prisma.broadcast.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw notFound('Broadcast not found');
    const sent = await this.broadcasts.send(id);
    if (!sent) throw conflict('INVALID_STATE', 'This broadcast was already sent');
    await this.audit.log(adminId, 'broadcast.send', 'broadcast', id, { sentCount: sent.sentCount });
    return dto(sent);
  }

  async remove(adminId: string, id: string): Promise<void> {
    const b = await this.prisma.broadcast.findUnique({ where: { id } });
    if (!b) throw notFound('Broadcast not found');
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.broadcast.deleteMany({ where: { id, sentAt: null } });
      if (r.count === 0) throw conflict('INVALID_STATE', 'A sent broadcast cannot be deleted');
      await this.audit.log(adminId, 'broadcast.delete', 'broadcast', id, { title: b.title }, tx);
    });
  }

  async audienceCount(audience: AdminBroadcastAudience): Promise<number> {
    return (await this.broadcasts.audienceUserIds(audience)).length;
  }
}

function dto(b: Broadcast): AdminBroadcast {
  return {
    id: b.id,
    title: b.title,
    body: b.body,
    audience: (b.audience ?? {}) as AdminBroadcastAudience,
    status: b.sentAt ? 'SENT' : b.scheduledAt ? 'SCHEDULED' : 'DRAFT',
    scheduledAt: b.scheduledAt?.toISOString() ?? null,
    sentAt: b.sentAt?.toISOString() ?? null,
    sentCount: b.sentCount,
    createdAt: b.createdAt.toISOString(),
  };
}
