import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../prisma/prisma.service.js';
import { GroupAccessService } from '../groups/group-access.service.js';
import { RateLimitService } from '../redis/rate-limit.service.js';
import { badRequest, notFound } from '../common/errors.js';
import { env } from '../config/env.js';
import { maskAnswerId, parseWritten } from '../questions/written.js';

export const ReportReason = z
  .enum(['SPAM', 'HARASSMENT', 'HATE', 'SEXUAL', 'VIOLENCE', 'SELF_HARM', 'OTHER'])
  .meta({ id: 'ReportReason' });

export const CreateReportRequest = z
  .object({
    /**
     * PHOTO: targetId = id of a photo challenge submission (PLAN §3.13).
     * ANSWER: targetId = `WrittenAnswer.id` of a WRITE question (PLAN §3.14).
     */
    targetType: z.enum(['USER', 'MESSAGE', 'QUESTION', 'GROUP', 'PHOTO', 'ANSWER']),
    targetId: z.uuid(),
    /** Group the report comes from (needed for USER, used to check membership). */
    groupId: z.uuid(),
    reason: ReportReason,
    details: z.string().trim().max(500).optional(),
  })
  .meta({ id: 'CreateReportRequest' });
export type CreateReportRequest = z.infer<typeof CreateReportRequest>;

const REPORTS_PER_HOUR = 10;

/** Content reports (PLAN §4.5, §10.7) — reviewed in the dashboard moderation queue (Faza 4). */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GroupAccessService,
    private readonly rateLimit: RateLimitService,
  ) {}

  async create(userId: string, request: CreateReportRequest): Promise<void> {
    // Written answers are addressed by their public id; the report stores the real Answer id (for the dashboard).
    const input =
      request.targetType === 'ANSWER' ? { ...request, targetId: maskAnswerId(request.targetId, env().JWT_ACCESS_SECRET) } : request;
    await this.access.requireMember(input.groupId, userId);
    await this.rateLimit.hit(`report:${userId}`, REPORTS_PER_HOUR, 3600);
    if (input.targetType === 'USER' && input.targetId === userId) {
      throw badRequest('INVALID_REPORT_TARGET', 'You cannot report yourself');
    }
    if (input.targetType === 'PHOTO' && (await this.prisma.photoSubmission.count({ where: { id: input.targetId, userId } })) > 0) {
      throw badRequest('INVALID_REPORT_TARGET', 'You cannot report your own photo');
    }
    if (input.targetType === 'ANSWER' && (await this.prisma.answer.count({ where: { id: input.targetId, userId } })) > 0) {
      throw badRequest('INVALID_REPORT_TARGET', 'You cannot report your own answer');
    }
    if (!(await this.targetInGroup(input))) throw notFound('Report target not found');

    // One open report per reporter and target is enough.
    const existing = await this.prisma.report.findFirst({
      where: { reporterId: userId, targetType: input.targetType, targetId: input.targetId, status: 'OPEN' },
      select: { id: true },
    });
    const reason = input.details ? `${input.reason}: ${input.details}` : input.reason;
    if (existing) {
      await this.prisma.report.update({ where: { id: existing.id }, data: { reason } });
      return;
    }
    await this.prisma.report.create({
      data: { reporterId: userId, targetType: input.targetType, targetId: input.targetId, reason },
    });
  }

  private async targetInGroup(input: CreateReportRequest): Promise<boolean> {
    const groupId = input.groupId;
    switch (input.targetType) {
      case 'GROUP':
        return input.targetId === groupId;
      case 'USER':
        return (await this.prisma.groupMember.count({ where: { groupId, userId: input.targetId } })) > 0;
      case 'QUESTION':
        return (await this.prisma.groupQuestion.count({ where: { groupId, id: input.targetId } })) > 0;
      case 'MESSAGE':
        return (await this.prisma.message.count({ where: { id: input.targetId, groupQuestion: { groupId } } })) > 0;
      case 'PHOTO':
        return (
          (await this.prisma.photoSubmission.count({ where: { id: input.targetId, removedAt: null, challenge: { groupId } } })) > 0
        );
      case 'ANSWER': {
        // Only written answers (WRITE questions) that a moderator has not removed yet.
        const a = await this.prisma.answer.findFirst({
          where: { id: input.targetId, groupQuestion: { groupId, type: 'WRITE' } },
          select: { choice: true },
        });
        const written = parseWritten(a?.choice);
        return !!written && !written.removed;
      }
    }
  }
}
