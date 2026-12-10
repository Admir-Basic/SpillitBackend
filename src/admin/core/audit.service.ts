import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';

type Tx = Prisma.TransactionClient;

/** Every admin write is logged (PLAN §10.8): who, what, which entity, before/after or payload. */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async log(
    adminId: string,
    action: string,
    entity: string,
    entityId: string | null,
    diff?: Record<string, unknown>,
    tx?: Tx,
  ): Promise<void> {
    await (tx ?? this.prisma).auditLog.create({
      data: { adminId, action, entity, entityId, diff: (diff ?? undefined) as Prisma.InputJsonValue | undefined },
    });
  }
}
