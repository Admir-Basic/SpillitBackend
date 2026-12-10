import { z } from 'zod';
import { QuestionTypeSchema } from '../questions/questions.schemas.js';

/**
 * Monthly recap (PLAN §3.4). Dates are group-local calendar dates "YYYY-MM-DD"; `periodEnd` is EXCLUSIVE (the day
 * after the last day included) — display `periodEnd − 1 day`.
 */
const LocalDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const RecapBrief = z
  .object({
    id: z.uuid(),
    periodStart: LocalDate,
    /** Exclusive. */
    periodEnd: LocalDate,
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'RecapBrief' });
export type RecapBrief = z.infer<typeof RecapBrief>;

export const RecapList = z.object({ items: z.array(RecapBrief) }).meta({ id: 'RecapList' });
export type RecapList = z.infer<typeof RecapList>;

/** Resolved when the recap is read. `nickname: null` = the person left the group or deleted their account. */
export const RecapMember = z
  .object({ userId: z.uuid(), nickname: z.string().nullable(), avatarUrl: z.string().nullable() })
  .meta({ id: 'RecapMember' });
export type RecapMember = z.infer<typeof RecapMember>;

export const RecapMemberCount = z.object({ member: RecapMember, count: z.number().int() }).meta({ id: 'RecapMemberCount' });

export const RecapWinner = z
  .object({
    kind: z.enum(['member', 'option', 'team']),
    /** Member nickname (null = former member), localised option label, or the pair's nicknames joined with ' & '. */
    label: z.string().nullable(),
    emoji: z.string().nullable(),
    /** member: one entry; team: the pair; option: empty. */
    members: z.array(RecapMember),
  })
  .meta({ id: 'RecapWinner' });
export type RecapWinner = z.infer<typeof RecapWinner>;

export const RecapTopQuestion = z
  .object({
    questionId: z.uuid(),
    forDate: LocalDate,
    type: QuestionTypeSchema,
    isAnonymous: z.boolean(),
    /** Localised for the viewer. */
    text: z.string(),
    /** 👍 − 👎. */
    rating: z.number().int(),
    messagesCount: z.number().int(),
    totalVotes: z.number().int(),
    /** Always empty for anonymous and TEAMS questions. */
    winners: z.array(RecapWinner),
  })
  .meta({ id: 'RecapTopQuestion' });
export type RecapTopQuestion = z.infer<typeof RecapTopQuestion>;

export const GroupRecap = z
  .object({
    id: z.uuid(),
    groupId: z.uuid(),
    groupName: z.string(),
    periodStart: LocalDate,
    /** Exclusive. */
    periodEnd: LocalDate,
    createdAt: z.iso.datetime(),
    /** Questions with at least one vote. */
    questionsAnswered: z.number().int(),
    totalVotes: z.number().int(),
    messages: z.number().int(),
    /** round(100 × votes / Σ members eligible per answered question), max 100. */
    participationPct: z.number().int(),
    /** Picked most often in member questions (anonymous questions never count). */
    mostPicked: RecapMemberCount.nullable(),
    /** Most times #1 (ties included). */
    mostWins: RecapMemberCount.nullable(),
    /** Lowest median time from the question opening to the vote (≥ 3 votes). */
    fastestVoter: z.object({ member: RecapMember, medianSeconds: z.number().int(), answers: z.number().int() }).nullable(),
    longestStreak: z.object({ member: RecapMember, days: z.number().int() }).nullable(),
    chattiest: RecapMemberCount.nullable(),
    /** Author whose messages got the most reactions in total. */
    mostReactions: RecapMemberCount.nullable(),
    topQuestions: z.array(RecapTopQuestion),
  })
  .meta({ id: 'GroupRecap' });
export type GroupRecap = z.infer<typeof GroupRecap>;
