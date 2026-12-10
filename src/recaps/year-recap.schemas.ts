import { z } from 'zod';
import { QuestionTypeSchema } from '../questions/questions.schemas.js';
import { RecapMember, RecapMemberCount, RecapWinner } from './recaps.schemas.js';

/**
 * Year in review (PLAN §3.16). Dates are group-local calendar dates "YYYY-MM-DD": `periodStart` = 1 Jan,
 * `periodEnd` = 31 Dec — INCLUSIVE (unlike the monthly recap, whose periodEnd is exclusive).
 */
const LocalDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const YearRecapBrief = z
  .object({
    id: z.uuid(),
    kind: z.literal('YEAR'),
    year: z.number().int(),
    periodStart: LocalDate,
    /** Inclusive (31 Dec). */
    periodEnd: LocalDate,
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'YearRecapBrief' });
export type YearRecapBrief = z.infer<typeof YearRecapBrief>;

export const YearRecapList = z.object({ items: z.array(YearRecapBrief) }).meta({ id: 'YearRecapList' });
export type YearRecapList = z.infer<typeof YearRecapList>;

/** A non-anonymous question with its outcome ("closest" / "most one-sided"). */
export const YearRecapQuestion = z
  .object({
    questionId: z.uuid(),
    forDate: LocalDate,
    type: QuestionTypeSchema,
    /** Localised for the viewer. */
    text: z.string(),
    totalVotes: z.number().int(),
    /** Share of voters on the winning option, 0–100. */
    topPct: z.number().int(),
    /** (votes of #1 − votes of #2) / voters, 0–100. */
    marginPct: z.number().int(),
    winners: z.array(RecapWinner),
  })
  .meta({ id: 'YearRecapQuestion' });
export type YearRecapQuestion = z.infer<typeof YearRecapQuestion>;

export const GroupYearRecap = z
  .object({
    id: z.uuid(),
    groupId: z.uuid(),
    groupName: z.string(),
    kind: z.literal('YEAR'),
    year: z.number().int(),
    periodStart: LocalDate,
    /** Inclusive (31 Dec). */
    periodEnd: LocalDate,
    createdAt: z.iso.datetime(),
    /** Closed questions with at least one vote (quick games excluded). */
    questions: z.number().int(),
    totalVotes: z.number().int(),
    /** Chat messages on the year's questions. */
    messages: z.number().int(),
    /** Picked most often in member questions (anonymous questions never count). */
    mostPicked: RecapMemberCount.nullable(),
    /** Gave the most answers. */
    mostActive: RecapMemberCount.nullable(),
    /** Longest run of consecutive questions of the day answered within the year (min 2). */
    longestStreak: z.object({ member: RecapMember, days: z.number().int() }).nullable(),
    /** Month (1–12) with the most votes. */
    busiestMonth: z.object({ month: z.number().int().min(1).max(12), votes: z.number().int() }).nullable(),
    /** Smallest gap between #1 and #2 (≥ 3 votes, never an anonymous question). */
    closestQuestion: YearRecapQuestion.nullable(),
    /** Largest gap between #1 and #2 (≥ 3 votes, never an anonymous question). */
    mostOneSided: YearRecapQuestion.nullable(),
    /** Two members whose picks matched most often on non-anonymous questions (min 3 questions both answered). */
    bestPair: z
      .object({ members: z.array(RecapMember).length(2), matches: z.number().int(), shared: z.number().int() })
      .nullable(),
    /** Photo challenge wins per member, most first. */
    photoWinners: z.array(RecapMemberCount),
  })
  .meta({ id: 'GroupYearRecap' });
export type GroupYearRecap = z.infer<typeof GroupYearRecap>;
