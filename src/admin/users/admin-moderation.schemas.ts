import { z } from 'zod';
import { AdminUserRef, AdminUserStatus, PageQuery } from './admin-users.schemas.js';

// ───────────── Moderation (PLAN §10.7) ─────────────

const TargetType = z.enum(['USER', 'MESSAGE', 'QUESTION', 'GROUP', 'PHOTO', 'ANSWER']);
const ReportStatus = z.enum(['OPEN', 'ACTIONED', 'DISMISSED']);

export const AdminReportsQuery = z.object({
  ...PageQuery,
  status: ReportStatus.optional(),
  targetType: TargetType.optional(),
});
export type AdminReportsQuery = z.infer<typeof AdminReportsQuery>;

/** What the report points at, resolved for the moderation queue. Fields not matching targetType are null. */
export const AdminReportTarget = z
  .object({
    /** false when the target no longer exists (hard-deleted). */
    exists: z.boolean(),
    /** One-line preview: user name, group name, question text, message text or the photo challenge prompt. */
    label: z.string().nullable(),
    group: z.object({ id: z.uuid(), name: z.string(), deleted: z.boolean() }).nullable(),
    user: z.object({ id: z.uuid(), displayName: z.string().nullable(), status: AdminUserStatus }).nullable(),
    message: z
      .object({
        id: z.uuid(),
        text: z.string().nullable(),
        gifUrl: z.string().nullable(),
        author: AdminUserRef.nullable(),
        deleted: z.boolean(),
        questionId: z.uuid(),
      })
      .nullable(),
    question: z
      .object({
        id: z.uuid(),
        text: z.string(),
        source: z.enum(['DAILY', 'PACK', 'CUSTOM', 'PINNED', 'QUICK', 'AI']),
        templateId: z.uuid().nullable(),
        templateActive: z.boolean().nullable(),
        packSlug: z.string().nullable(),
        author: AdminUserRef.nullable(),
      })
      .nullable(),
    /** Photo challenge submission (PLAN §3.13); `group` is its group. */
    photo: z
      .object({
        id: z.uuid(),
        /** null once the photo was removed (the file is deleted). */
        imageUrl: z.string().nullable(),
        width: z.number().int(),
        height: z.number().int(),
        uploader: AdminUserRef,
        /** The uploader's nickname in that group. */
        uploaderNickname: z.string().nullable(),
        challengeId: z.uuid(),
        forDate: z.string(),
        prompt: z.string(),
        challengeStatus: z.enum(['OPEN', 'CLOSED']),
        votes: z.number().int(),
        removed: z.boolean(),
        createdAt: z.iso.datetime(),
      })
      .nullable(),
    /** Written answer of a WRITE question (PLAN §3.14); `group` is its group, `label` the answer text. */
    answer: z
      .object({
        /** Answer id (= the report's targetId). */
        id: z.uuid(),
        /** null once the text was removed. */
        text: z.string().nullable(),
        removed: z.boolean(),
        /** Shown to moderators also for anonymous questions (the app never shows it there). */
        author: AdminUserRef,
        /** The author's nickname in that group. */
        authorNickname: z.string().nullable(),
        questionId: z.uuid(),
        questionText: z.string(),
        isAnonymous: z.boolean(),
        createdAt: z.iso.datetime(),
      })
      .nullable()
      .optional(),
  })
  .meta({ id: 'AdminReportTarget' });
export type AdminReportTarget = z.infer<typeof AdminReportTarget>;

export const AdminReportItem = z
  .object({
    id: z.uuid(),
    targetType: TargetType,
    targetId: z.string(),
    reason: z.string(),
    status: ReportStatus,
    createdAt: z.iso.datetime(),
    resolvedAt: z.iso.datetime().nullable(),
    reporter: AdminUserRef,
    /** Other open reports on the same target (incl. this one when open). */
    openReportsOnTarget: z.number().int(),
    target: AdminReportTarget,
  })
  .meta({ id: 'AdminReportItem' });
export type AdminReportItem = z.infer<typeof AdminReportItem>;

export const AdminReportPage = z
  .object({ items: z.array(AdminReportItem), total: z.number().int(), page: z.number().int(), pageSize: z.number().int() })
  .meta({ id: 'AdminReportPage' });
export type AdminReportPage = z.infer<typeof AdminReportPage>;

export const AdminResolveReportRequest = z
  .object({
    /**
     * DISMISS: nothing wrong. DELETE_CONTENT: MESSAGE → soft-delete, QUESTION → deactivate its template,
     * USER → delete the account, GROUP → delete the group, PHOTO → remove the photo (file deleted, its votes
     * dropped), ANSWER → blank the written answer (the vote itself stays, the app shows it as removed).
     * BAN_USER: ban the reported user / the message, custom question, photo or written answer author.
     */
    action: z.enum(['DISMISS', 'DELETE_CONTENT', 'BAN_USER']),
    note: z.string().trim().max(500).optional(),
  })
  .meta({ id: 'AdminResolveReportRequest' });
export type AdminResolveReportRequest = z.infer<typeof AdminResolveReportRequest>;

export const AdminResolveReportResult = z
  .object({
    report: AdminReportItem,
    /** Open reports on the same target that were closed together with this one. */
    alsoResolved: z.number().int(),
  })
  .meta({ id: 'AdminResolveReportResult' });
export type AdminResolveReportResult = z.infer<typeof AdminResolveReportResult>;

export const AdminWorstQuestionsQuery = z.object({
  /** Minimum 👍 + 👎 votes before a question is ranked. */
  minVotes: z.coerce.number().int().min(1).max(10_000).default(10),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  packSlug: z.string().trim().max(64).optional(),
  /** Include already deactivated templates (default: active only). */
  includeInactive: z.enum(['true', 'false']).optional(),
});
export type AdminWorstQuestionsQuery = z.infer<typeof AdminWorstQuestionsQuery>;

export const AdminWorstQuestion = z
  .object({
    templateId: z.uuid(),
    text: z.string(),
    type: z.string(),
    isActive: z.boolean(),
    ratingUp: z.number().int(),
    ratingDown: z.number().int(),
    /** 👎 share of all ratings, 0–100. */
    downPercent: z.number().int(),
    timesUsed: z.number().int(),
    pack: z.object({ id: z.uuid(), slug: z.string(), name: z.string() }),
  })
  .meta({ id: 'AdminWorstQuestion' });
export type AdminWorstQuestion = z.infer<typeof AdminWorstQuestion>;

export const AdminWorstQuestionList = z
  .object({ items: z.array(AdminWorstQuestion) })
  .meta({ id: 'AdminWorstQuestionList' });
export type AdminWorstQuestionList = z.infer<typeof AdminWorstQuestionList>;
