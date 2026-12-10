import { Injectable } from '@nestjs/common';
import type { Prisma, Report } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { RealtimeEmitter } from '../../realtime/realtime.emitter.js';
import { conflict, notFound } from '../../common/errors.js';
import { pickText } from '../../common/i18n.js';
import { formatDate } from '../../common/time.js';
import { PhotoChallengeService } from '../../photo/photo-challenge.service.js';
import { parseWritten } from '../../questions/written.js';
import type { AuthAdmin } from '../core/admin-auth.js';
import { AuditService } from '../core/audit.service.js';
import type {
  AdminReportItem,
  AdminReportPage,
  AdminReportTarget,
  AdminReportsQuery,
  AdminResolveReportRequest,
  AdminResolveReportResult,
  AdminWorstQuestionList,
  AdminWorstQuestionsQuery,
} from './admin-moderation.schemas.js';
import { AdminGroupsService } from './admin-groups.service.js';
import { AdminUsersService, iso, isoOrNull, isUuid, userStatus, type AfterCommit } from './admin-users.service.js';

type ReportRow = Report & { reporter: { id: string; displayName: string | null } };

const EMPTY_TARGET: AdminReportTarget = {
  exists: false,
  label: null,
  group: null,
  user: null,
  message: null,
  question: null,
  photo: null,
  answer: null,
};

/** Moderation (PLAN §10.7): report queue with resolved previews, resolve actions, worst-rated questions. */
@Injectable()
export class AdminModerationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeEmitter,
    private readonly users: AdminUsersService,
    private readonly groups: AdminGroupsService,
    private readonly photos: PhotoChallengeService,
  ) {}

  async list(q: AdminReportsQuery): Promise<AdminReportPage> {
    const where: Prisma.ReportWhereInput = { status: q.status, targetType: q.targetType };
    const [total, rows] = await Promise.all([
      this.prisma.report.count({ where }),
      this.prisma.report.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: { reporter: { select: { id: true, displayName: true } } },
      }),
    ]);
    return { items: await this.toItems(rows), total, page: q.page, pageSize: q.pageSize };
  }

  async resolve(id: string, input: AdminResolveReportRequest, admin: AuthAdmin): Promise<AdminResolveReportResult> {
    const report = await this.prisma.report.findUnique({ where: { id } });
    if (!report) throw notFound('Report not found');
    if (report.status !== 'OPEN') throw conflict('INVALID_STATE', 'The report is already resolved');
    const reason = { reportId: id, note: input.note ?? null };

    const effects: AfterCommit[] = [];
    const outcome: Record<string, unknown> = {};
    const alsoResolved = await this.prisma.$transaction(async (tx) => {
      // Lock the report so two moderators can't resolve it twice.
      const [locked] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM "Report" WHERE id = ${id}::uuid FOR UPDATE`;
      if (locked?.status !== 'OPEN') throw conflict('INVALID_STATE', 'The report is already resolved');

      if (input.action === 'DELETE_CONTENT') {
        await this.deleteContent(tx, report, admin.adminId, reason, effects, outcome);
      } else if (input.action === 'BAN_USER') {
        const userId = await this.userToBan(tx, report);
        outcome.bannedUserId = userId;
        outcome.banned = await this.users.banTx(tx, userId, admin.adminId, reason);
      }

      const status = input.action === 'DISMISS' ? 'DISMISSED' : 'ACTIONED';
      const now = new Date();
      const others = await tx.report.updateMany({
        where: { targetType: report.targetType, targetId: report.targetId, status: 'OPEN', id: { not: id } },
        data: { status, resolvedAt: now },
      });
      await tx.report.update({ where: { id }, data: { status, resolvedAt: now } });
      await this.audit.log(
        admin.adminId,
        'report.resolve',
        'report',
        id,
        {
          action: input.action,
          note: input.note ?? null,
          targetType: report.targetType,
          targetId: report.targetId,
          alsoResolved: others.count,
          ...outcome,
        },
        tx,
      );
      return others.count;
    });
    for (const run of effects) await run();

    const row = await this.prisma.report.findUniqueOrThrow({
      where: { id },
      include: { reporter: { select: { id: true, displayName: true } } },
    });
    const [item] = await this.toItems([row]);
    return { report: item!, alsoResolved };
  }

  async worstQuestions(q: AdminWorstQuestionsQuery): Promise<AdminWorstQuestionList> {
    const includeInactive = q.includeInactive === 'true';
    const packSlug = q.packSlug ?? null;
    const ranked = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT t.id FROM "QuestionTemplate" t JOIN "Pack" p ON p.id = t."packId"
      WHERE t."ratingUp" + t."ratingDown" >= ${q.minVotes}
        AND (${includeInactive} OR t."isActive")
        AND (${packSlug}::text IS NULL OR p.slug = ${packSlug}::text)
      ORDER BY t."ratingDown"::float / (t."ratingUp" + t."ratingDown") DESC, t."ratingDown" DESC, t.id
      LIMIT ${q.limit}`;
    const templates = await this.prisma.questionTemplate.findMany({
      where: { id: { in: ranked.map((r) => r.id) } },
      include: { pack: { select: { id: true, slug: true, name: true } } },
    });
    const byId = new Map(templates.map((t) => [t.id, t]));
    return {
      items: ranked
        .map((r) => byId.get(r.id))
        .filter((t) => !!t)
        .map((t) => {
          const votes = t.ratingUp + t.ratingDown;
          return {
            templateId: t.id,
            text: pickText(t.text, 'en'),
            type: t.type,
            isActive: t.isActive,
            ratingUp: t.ratingUp,
            ratingDown: t.ratingDown,
            downPercent: votes ? Math.round((t.ratingDown / votes) * 100) : 0,
            timesUsed: t.timesUsed,
            pack: { id: t.pack.id, slug: t.pack.slug, name: pickText(t.pack.name, 'en') },
          };
        }),
    };
  }

  // ───────────── Resolve helpers ─────────────

  private async deleteContent(
    tx: Prisma.TransactionClient,
    report: Report,
    adminId: string,
    reason: Record<string, unknown>,
    effects: AfterCommit[],
    outcome: Record<string, unknown>,
  ): Promise<void> {
    switch (report.targetType) {
      case 'MESSAGE': {
        const m = isUuid(report.targetId)
          ? await tx.message.findUnique({
              where: { id: report.targetId },
              select: { id: true, deletedAt: true, groupQuestion: { select: { id: true, groupId: true } } },
            })
          : null;
        if (!m) throw notFound('Message not found');
        if (m.deletedAt) {
          outcome.messageDeleted = false;
          return;
        }
        // Same as the chat's own delete (ChatService.remove) + `message:deleted` for live clients.
        await tx.message.update({
          where: { id: m.id },
          data: { deletedAt: new Date(), text: null, gifUrl: null, gifProvider: null, gifWidth: null, gifHeight: null },
        });
        await tx.messageReaction.deleteMany({ where: { messageId: m.id } });
        await tx.groupQuestion.update({ where: { id: m.groupQuestion.id }, data: { messagesCount: { decrement: 1 } } });
        await this.audit.log(adminId, 'message.delete', 'message', m.id, reason, tx);
        outcome.messageDeleted = true;
        effects.push(() =>
          this.realtime.toGroup(m.groupQuestion.groupId, 'message:deleted', {
            groupId: m.groupQuestion.groupId,
            questionId: m.groupQuestion.id,
            messageId: m.id,
          }),
        );
        return;
      }
      case 'QUESTION': {
        const q = isUuid(report.targetId)
          ? await tx.groupQuestion.findUnique({ where: { id: report.targetId }, select: { templateId: true } })
          : null;
        if (!q) throw notFound('Question not found');
        if (!q.templateId) {
          // A member's own question has no template to retire; ban its author with BAN_USER if needed.
          outcome.templateDeactivated = false;
          return;
        }
        await tx.questionTemplate.update({ where: { id: q.templateId }, data: { isActive: false } });
        await this.audit.log(adminId, 'question.deactivate', 'questionTemplate', q.templateId, reason, tx);
        outcome.templateDeactivated = true;
        outcome.templateId = q.templateId;
        return;
      }
      case 'USER': {
        if (!isUuid(report.targetId)) throw notFound('User not found');
        effects.push(...(await this.users.softDeleteTx(tx, report.targetId, adminId, reason)));
        outcome.userDeleted = true;
        return;
      }
      case 'GROUP': {
        if (!isUuid(report.targetId) || !(await tx.group.findUnique({ where: { id: report.targetId }, select: { id: true } }))) {
          throw notFound('Group not found');
        }
        outcome.groupDeleted = await this.groups.softDeleteTx(tx, report.targetId, adminId, reason);
        return;
      }
      case 'PHOTO': {
        // Photo challenge (PLAN §3.13): hidden for everyone, file deleted, its votes dropped, `photo:updated`.
        const res = isUuid(report.targetId) ? await this.photos.removeSubmissionTx(tx, report.targetId) : null;
        if (!res) throw notFound('Photo not found');
        outcome.photoRemoved = res.removed;
        if (!res.removed) return;
        await this.audit.log(
          adminId,
          'photo.remove',
          'photoSubmission',
          report.targetId,
          { ...reason, userId: res.userId, groupId: res.groupId, challengeId: res.challengeId },
          tx,
        );
        effects.push(...res.effects);
        return;
      }
      case 'ANSWER': {
        // Written answer (PLAN §3.14): only the text goes. The Answer row stays, so answer counts, streaks and coins
        // are untouched and the app shows "removed" in its place.
        const a = isUuid(report.targetId)
          ? await tx.answer.findUnique({
              where: { id: report.targetId },
              select: {
                id: true,
                userId: true,
                choice: true,
                groupQuestion: { select: { id: true, groupId: true, answersCount: true, group: { select: { memberCount: true } } } },
              },
            })
          : null;
        const written = parseWritten(a?.choice);
        if (!a || !written) throw notFound('Answer not found');
        if (written.removed) {
          outcome.answerRemoved = false;
          return;
        }
        // jsonb_set keeps the author's own "best answer" vote (likedAnswerId) in the same JSON.
        await tx.$executeRaw`
          UPDATE "Answer"
          SET choice = jsonb_set(jsonb_set(choice, '{text}', '""'::jsonb), '{removed}', 'true'::jsonb)
          WHERE id = ${a.id}::uuid`;
        const q = a.groupQuestion;
        await this.audit.log(adminId, 'answer.remove', 'answer', a.id, { ...reason, userId: a.userId, groupId: q.groupId, questionId: q.id }, tx);
        outcome.answerRemoved = true;
        // Same signal as a new vote: clients refetch the question.
        effects.push(() =>
          this.realtime.toGroup(q.groupId, 'answer:new', {
            groupId: q.groupId,
            questionId: q.id,
            answersCount: q.answersCount,
            memberCount: q.group.memberCount,
          }),
        );
        return;
      }
    }
  }

  /**
   * USER → that user; MESSAGE → its author; QUESTION → the member who wrote it (own questions only); PHOTO → its
   * uploader; ANSWER → who wrote it.
   */
  private async userToBan(tx: Prisma.TransactionClient, report: Report): Promise<string> {
    if (!isUuid(report.targetId)) throw notFound('Report target not found');
    switch (report.targetType) {
      case 'USER':
        return report.targetId;
      case 'MESSAGE': {
        const m = await tx.message.findUnique({ where: { id: report.targetId }, select: { userId: true } });
        if (!m?.userId) throw conflict('INVALID_STATE', 'The message has no author anymore');
        return m.userId;
      }
      case 'QUESTION': {
        const q = await tx.groupQuestion.findUnique({ where: { id: report.targetId }, select: { customById: true } });
        if (!q?.customById) throw conflict('INVALID_STATE', 'Only a member-written question has an author to ban');
        return q.customById;
      }
      case 'GROUP':
        throw conflict('INVALID_STATE', 'A group report has no single user to ban — delete the group or ban a member');
      case 'PHOTO': {
        const p = await tx.photoSubmission.findUnique({ where: { id: report.targetId }, select: { userId: true } });
        if (!p) throw conflict('INVALID_STATE', 'The photo no longer exists');
        return p.userId;
      }
      case 'ANSWER': {
        const a = await tx.answer.findUnique({ where: { id: report.targetId }, select: { userId: true } });
        if (!a) throw conflict('INVALID_STATE', 'The answer no longer exists');
        return a.userId;
      }
    }
  }

  // ───────────── Queue rows ─────────────

  private async toItems(rows: ReportRow[]): Promise<AdminReportItem[]> {
    const ids = (type: Report['targetType']) => [
      ...new Set(rows.filter((r) => r.targetType === type && isUuid(r.targetId)).map((r) => r.targetId)),
    ];
    const userIds = ids('USER');
    const groupIds = ids('GROUP');
    const messageIds = ids('MESSAGE');
    const questionIds = ids('QUESTION');
    const photoIds = ids('PHOTO');
    const answerIds = ids('ANSWER');
    const groupSel = { select: { id: true, name: true, locale: true, deletedAt: true } } as const;

    const [users, groups, messages, questions, photos, answers, openCounts] = await Promise.all([
      userIds.length
        ? this.prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, displayName: true, bannedAt: true, deletedAt: true },
          })
        : [],
      groupIds.length ? this.prisma.group.findMany({ where: { id: { in: groupIds } }, ...groupSel }) : [],
      messageIds.length
        ? this.prisma.message.findMany({
            where: { id: { in: messageIds } },
            include: {
              user: { select: { id: true, displayName: true } },
              groupQuestion: { select: { id: true, group: groupSel } },
            },
          })
        : [],
      questionIds.length
        ? this.prisma.groupQuestion.findMany({
            where: { id: { in: questionIds } },
            include: {
              group: groupSel,
              template: { select: { isActive: true } },
              groupPack: { select: { pack: { select: { slug: true } } } },
              customBy: { select: { id: true, displayName: true } },
            },
          })
        : [],
      photoIds.length
        ? this.prisma.photoSubmission.findMany({
            where: { id: { in: photoIds } },
            include: {
              user: { select: { id: true, displayName: true } },
              challenge: { select: { id: true, forDate: true, prompt: true, status: true, group: groupSel } },
            },
          })
        : [],
      answerIds.length
        ? this.prisma.answer.findMany({
            where: { id: { in: answerIds } },
            include: {
              user: { select: { id: true, displayName: true } },
              groupQuestion: { select: { id: true, renderedText: true, isAnonymous: true, group: groupSel } },
            },
          })
        : [],
      rows.length
        ? this.prisma.report.groupBy({
            by: ['targetType', 'targetId'],
            where: { status: 'OPEN', targetId: { in: [...new Set(rows.map((r) => r.targetId))] } },
            _count: { _all: true },
          })
        : [],
    ]);

    const toGroup = (g: { id: string; name: string; deletedAt: Date | null }) => ({ id: g.id, name: g.name, deleted: !!g.deletedAt });
    const targets = new Map<string, AdminReportTarget>();
    for (const u of users) {
      targets.set(`USER:${u.id}`, {
        ...EMPTY_TARGET,
        exists: true,
        label: u.displayName,
        user: { id: u.id, displayName: u.displayName, status: userStatus(u) },
      });
    }
    for (const g of groups) {
      targets.set(`GROUP:${g.id}`, { ...EMPTY_TARGET, exists: true, label: g.name, group: toGroup(g) });
    }
    for (const m of messages) {
      targets.set(`MESSAGE:${m.id}`, {
        ...EMPTY_TARGET,
        exists: true,
        label: m.deletedAt ? null : (m.text ?? (m.gifUrl ? 'GIF' : null)),
        group: toGroup(m.groupQuestion.group),
        message: {
          id: m.id,
          text: m.text,
          gifUrl: m.gifUrl,
          author: m.user ? { id: m.user.id, displayName: m.user.displayName } : null,
          deleted: !!m.deletedAt,
          questionId: m.groupQuestion.id,
        },
      });
    }
    for (const q of questions) {
      const text = pickText(q.renderedText, q.group.locale);
      targets.set(`QUESTION:${q.id}`, {
        ...EMPTY_TARGET,
        exists: true,
        label: text,
        group: toGroup(q.group),
        question: {
          id: q.id,
          text,
          source: q.source,
          templateId: q.templateId,
          templateActive: q.template?.isActive ?? null,
          packSlug: q.groupPack?.pack.slug ?? null,
          author: q.customBy ? { id: q.customBy.id, displayName: q.customBy.displayName } : null,
        },
      });
    }
    const nicknameOf = [
      ...photos.map((p) => ({ groupId: p.challenge.group.id, userId: p.userId })),
      ...answers.map((a) => ({ groupId: a.groupQuestion.group.id, userId: a.userId })),
    ];
    const nicknames = nicknameOf.length
      ? await this.prisma.groupMember.findMany({
          where: { OR: nicknameOf },
          select: { groupId: true, userId: true, nickname: true },
        })
      : [];
    const nickname = new Map(nicknames.map((n) => [`${n.groupId}:${n.userId}`, n.nickname]));
    for (const a of answers) {
      const written = parseWritten(a.choice);
      if (!written) continue;
      const g = a.groupQuestion.group;
      const text = written.removed ? null : written.text;
      targets.set(`ANSWER:${a.id}`, {
        ...EMPTY_TARGET,
        exists: true,
        label: text,
        group: toGroup(g),
        answer: {
          id: a.id,
          text,
          removed: written.removed,
          author: { id: a.user.id, displayName: a.user.displayName },
          authorNickname: nickname.get(`${g.id}:${a.userId}`) ?? null,
          questionId: a.groupQuestion.id,
          questionText: pickText(a.groupQuestion.renderedText, g.locale),
          isAnonymous: a.groupQuestion.isAnonymous,
          createdAt: iso(a.createdAt),
        },
      });
    }
    for (const p of photos) {
      const prompt = pickText(p.challenge.prompt, p.challenge.group.locale);
      targets.set(`PHOTO:${p.id}`, {
        ...EMPTY_TARGET,
        exists: true,
        label: prompt,
        group: toGroup(p.challenge.group),
        photo: {
          id: p.id,
          // The file is deleted when a photo is removed.
          imageUrl: p.removedAt ? null : p.imageUrl,
          width: p.width,
          height: p.height,
          uploader: { id: p.user.id, displayName: p.user.displayName },
          uploaderNickname: nickname.get(`${p.challenge.group.id}:${p.userId}`) ?? null,
          challengeId: p.challenge.id,
          forDate: formatDate(p.challenge.forDate),
          prompt,
          challengeStatus: p.challenge.status,
          votes: p.votesCount,
          removed: !!p.removedAt,
          createdAt: iso(p.createdAt),
        },
      });
    }
    const open = new Map(openCounts.map((c) => [`${c.targetType}:${c.targetId}`, c._count._all]));

    return rows.map((r) => ({
      id: r.id,
      targetType: r.targetType,
      targetId: r.targetId,
      reason: r.reason,
      status: r.status,
      createdAt: iso(r.createdAt),
      resolvedAt: isoOrNull(r.resolvedAt),
      reporter: { id: r.reporter.id, displayName: r.reporter.displayName },
      openReportsOnTarget: open.get(`${r.targetType}:${r.targetId}`) ?? 0,
      target: targets.get(`${r.targetType}:${r.targetId}`) ?? EMPTY_TARGET,
    }));
  }
}
