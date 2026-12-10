import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../core/audit.service.js';
import { badRequest, conflict, notFound } from '../../common/errors.js';
import { PLAYABLE_TYPES } from '../../questions/render.js';
import type { AdminI18nText, AdminQuestionType } from './question-rules.js';
import type { AdminPinnedList, AdminPinnedQuestion, PinnedQuery } from './admin-content.schemas.js';

const DAY = 86_400_000;
const MAX_RANGE_DAYS = 400;
const asDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const isoDate = (d: Date) => d.toISOString().slice(0, 10);

/**
 * "Pitanje dana" calendar (PLAN §5.1, §10.4): QuestionTemplate.pinnedFor = the date on which the template is the
 * question of the day for every group (forDate in the group's timezone). One question per date.
 */
@Injectable()
export class AdminPinnedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(query: PinnedQuery): Promise<AdminPinnedList> {
    const from = query.from ? asDate(query.from) : asDate(isoDate(new Date()));
    const to = query.to ? asDate(query.to) : new Date(from.getTime() + 60 * DAY);
    if (to < from) throw badRequest('INVALID_CHOICE', '`to` is before `from`');
    if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * DAY) throw badRequest('INVALID_CHOICE', `At most ${MAX_RANGE_DAYS} days`);
    const rows = await this.prisma.questionTemplate.findMany({
      where: { pinnedFor: { gte: from, lte: to } },
      orderBy: { pinnedFor: 'asc' },
      include: { pack: { select: { slug: true } } },
    });
    return { items: rows.map((t) => this.dto(t)) };
  }

  /** Pins `templateId` on `date`; a question already pinned on that date is unpinned. */
  async pin(adminId: string, date: string, templateId: string): Promise<AdminPinnedQuestion> {
    const t = await this.prisma.questionTemplate.findUnique({ where: { id: templateId } });
    if (!t) throw notFound('Question not found');
    if (!t.isActive) throw conflict('INVALID_STATE', 'Inactive questions cannot be pinned');
    if (!(PLAYABLE_TYPES as readonly string[]).includes(t.type)) throw conflict('INVALID_STATE', `${t.type} questions cannot be pinned`);
    const day = asDate(date);
    const row = await this.prisma.$transaction(async (tx) => {
      const replaced = await tx.questionTemplate.findMany({ where: { pinnedFor: day, id: { not: templateId } }, select: { id: true } });
      await tx.questionTemplate.updateMany({ where: { pinnedFor: day, id: { not: templateId } }, data: { pinnedFor: null } });
      const updated = await tx.questionTemplate.update({
        where: { id: templateId },
        data: { pinnedFor: day },
        include: { pack: { select: { slug: true } } },
      });
      await this.audit.log(
        adminId,
        'question.pin',
        'question',
        templateId,
        { date, previousDate: t.pinnedFor ? isoDate(t.pinnedFor) : null, replaced: replaced.map((r) => r.id) },
        tx,
      );
      return updated;
    });
    return this.dto(row);
  }

  async unpin(adminId: string, date: string): Promise<void> {
    const day = asDate(date);
    const pinned = await this.prisma.questionTemplate.findMany({ where: { pinnedFor: day }, select: { id: true } });
    if (pinned.length === 0) throw notFound('Nothing pinned on that date');
    await this.prisma.$transaction(async (tx) => {
      await tx.questionTemplate.updateMany({ where: { pinnedFor: day }, data: { pinnedFor: null } });
      await this.audit.log(adminId, 'question.unpin', 'question', pinned[0]!.id, { date, ids: pinned.map((p) => p.id) }, tx);
    });
  }

  private dto(t: {
    id: string;
    packId: string;
    type: string;
    text: unknown;
    isActive: boolean;
    pinnedFor: Date | null;
    pack: { slug: string };
  }): AdminPinnedQuestion {
    return {
      date: isoDate(t.pinnedFor!),
      question: {
        id: t.id,
        packId: t.packId,
        packSlug: t.pack.slug,
        type: t.type as AdminQuestionType,
        text: t.text as AdminI18nText,
        isActive: t.isActive,
      },
    };
  }
}
