import { z } from 'zod';
import { QuestionToneSchema } from '../../questions/tone.js';
import { AdminReportBrief, AdminUserStatus, BoolQuery, PageQuery, SortOrder } from './admin-users.schemas.js';

// ───────────── Groups (PLAN §10.3) ─────────────

export const AdminGroupStatus = z.enum(['active', 'deleted']).meta({ id: 'AdminGroupStatus' });

export const AdminGroupsQuery = z.object({
  ...PageQuery,
  /** id (exact), name, shortId, invite code, or a member nickname. */
  q: z.string().trim().max(100).optional(),
  status: AdminGroupStatus.optional(),
  premium: BoolQuery.optional(),
  locale: z.string().trim().max(10).optional(),
  sort: z.enum(['createdAt', 'lastActivityAt', 'memberCount']).default('createdAt'),
  order: SortOrder,
});
export type AdminGroupsQuery = z.infer<typeof AdminGroupsQuery>;

const GroupAdminRef = z.object({ id: z.uuid(), nickname: z.string().nullable() });

export const AdminGroupRow = z
  .object({
    id: z.uuid(),
    name: z.string(),
    shortId: z.string(),
    admin: GroupAdminRef,
    memberCount: z.number().int(),
    createdAt: z.iso.datetime(),
    lastActivityAt: z.iso.datetime(),
    /** GroupPacks the group ever got (coins, IAP, promo, free). */
    packsBought: z.number().int(),
    isPremium: z.boolean(),
    locale: z.string(),
    questionDays: z.enum(['EVERY_DAY', 'WEEKDAYS']),
    status: AdminGroupStatus,
    deletedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'AdminGroupRow' });
export type AdminGroupRow = z.infer<typeof AdminGroupRow>;

export const AdminGroupPage = z
  .object({ items: z.array(AdminGroupRow), total: z.number().int(), page: z.number().int(), pageSize: z.number().int() })
  .meta({ id: 'AdminGroupPage' });
export type AdminGroupPage = z.infer<typeof AdminGroupPage>;

export const AdminQuestionResults = z
  .object({
    totalVotes: z.number().int(),
    /** Anonymous question below the minimum vote count (or a TEAMS question): no per-option counts. */
    hidden: z.boolean(),
    /** Aggregate counts only — never who voted for what. */
    options: z.array(z.object({ key: z.string(), label: z.string(), votes: z.number().int(), percent: z.number().int() })),
  })
  .meta({ id: 'AdminQuestionResults' });
export type AdminQuestionResults = z.infer<typeof AdminQuestionResults>;

export const AdminGroupDetail = z
  .object({
    group: z.object({
      id: z.uuid(),
      name: z.string(),
      shortId: z.string(),
      admin: GroupAdminRef,
      timezone: z.string(),
      dailyTime: z.string(),
      questionDays: z.enum(['EVERY_DAY', 'WEEKDAYS']),
      /** Group tone (PLAN §5.4). */
      tone: QuestionToneSchema,
      allowAdult: z.boolean(),
      requireApproval: z.boolean(),
      isPremium: z.boolean(),
      locale: z.string(),
      memberCount: z.number().int(),
      createdAt: z.iso.datetime(),
      lastActivityAt: z.iso.datetime(),
      deletedAt: z.iso.datetime().nullable(),
      status: AdminGroupStatus,
    }),
    members: z.array(
      z.object({
        userId: z.uuid(),
        displayName: z.string().nullable(),
        nickname: z.string(),
        role: z.enum(['ADMIN', 'MEMBER']),
        streak: z.number().int(),
        bestStreak: z.number().int(),
        joinedAt: z.iso.datetime(),
        leftAt: z.iso.datetime().nullable(),
        userStatus: AdminUserStatus,
      }),
    ),
    /** Last 30 questions, newest first. */
    questions: z.array(
      z.object({
        id: z.uuid(),
        forDate: z.iso.date(),
        slotKey: z.string(),
        source: z.enum(['DAILY', 'PACK', 'CUSTOM', 'PINNED', 'QUICK', 'AI']),
        type: z.string(),
        status: z.enum(['WAITING', 'OPEN', 'CLOSED']),
        text: z.string(),
        isAnonymous: z.boolean(),
        templateId: z.uuid().nullable(),
        packSlug: z.string().nullable(),
        answersCount: z.number().int(),
        messagesCount: z.number().int(),
        results: AdminQuestionResults,
      }),
    ),
    packs: z.array(
      z.object({
        id: z.uuid(),
        pack: z.object({ id: z.uuid(), slug: z.string(), name: z.string(), emoji: z.string().nullable() }),
        paidWith: z.enum(['COINS', 'IAP', 'FREE', 'PROMO']),
        boughtBy: z.object({ id: z.uuid(), nickname: z.string().nullable() }).nullable(),
        boughtAt: z.iso.datetime(),
        totalQuestions: z.number().int(),
        remainingQuestions: z.number().int(),
      }),
    ),
    /** Reports on the group itself and on its questions / messages (last 50). */
    reports: z.array(AdminReportBrief),
  })
  .meta({ id: 'AdminGroupDetail' });
export type AdminGroupDetail = z.infer<typeof AdminGroupDetail>;

export const AdminGrantPackRequest = z
  .object({ packSlug: z.string().trim().min(1).max(64) })
  .meta({ id: 'AdminGrantPackRequest' });
export type AdminGrantPackRequest = z.infer<typeof AdminGrantPackRequest>;

export const AdminGrantPackResult = z
  .object({ groupPackId: z.uuid(), packSlug: z.string(), firstQuestionId: z.uuid().nullable() })
  .meta({ id: 'AdminGrantPackResult' });
export type AdminGrantPackResult = z.infer<typeof AdminGrantPackResult>;

/** Recap generated "now" from the dashboard (last 30 days incl. today, group-local). periodEnd is exclusive. */
export const AdminGenerateRecapResult = z
  .object({ recapId: z.uuid(), periodStart: z.string(), periodEnd: z.string(), pushedTo: z.number().int() })
  .meta({ id: 'AdminGenerateRecapResult' });
export type AdminGenerateRecapResult = z.infer<typeof AdminGenerateRecapResult>;

/** Weekly awards generated "now" from the dashboard (current week so far, group-local). weekEnd is exclusive. */
export const AdminGenerateAwardsResult = z
  .object({ awardId: z.uuid(), weekStart: z.string(), weekEnd: z.string(), pushedTo: z.number().int() })
  .meta({ id: 'AdminGenerateAwardsResult' });
export type AdminGenerateAwardsResult = z.infer<typeof AdminGenerateAwardsResult>;
