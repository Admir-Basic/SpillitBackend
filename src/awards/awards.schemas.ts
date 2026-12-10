import { z } from 'zod';
import { MemberLite } from '../questions/questions.schemas.js';
import { RecapMember } from '../recaps/recaps.schemas.js';
import { AWARD_KEYS } from './awards.stats.js';
import { TITLE_KEYS } from './member-card.stats.js';

/**
 * Weekly awards (PLAN §3.10) and the member card (PLAN §3.11). Dates are group-local calendar dates "YYYY-MM-DD";
 * `weekStart` is a Monday and `weekEnd` is EXCLUSIVE (the following Monday) — display `weekEnd − 1 day`.
 */
const LocalDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const WeeklyAwardKey = z.enum(AWARD_KEYS).meta({ id: 'WeeklyAwardKey' });

export const WeeklyAwardsBrief = z
  .object({
    id: z.uuid(),
    weekStart: LocalDate,
    /** Exclusive. */
    weekEnd: LocalDate,
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'WeeklyAwardsBrief' });
export type WeeklyAwardsBrief = z.infer<typeof WeeklyAwardsBrief>;

export const WeeklyAwardEntry = z
  .object({
    key: WeeklyAwardKey,
    /** Resolved when read; `nickname: null` = the person left the group or deleted their account. */
    member: RecapMember,
    /**
     * star: votes received · inSync: times voted for a winner · oracle: correct predictions · alwaysThere: answers ·
     * chatterbox: messages · photo: votes for the winning photo.
     */
    value: z.number().int(),
  })
  .meta({ id: 'WeeklyAwardEntry' });
export type WeeklyAwardEntry = z.infer<typeof WeeklyAwardEntry>;

export const WeeklyAwards = z
  .object({
    id: z.uuid(),
    groupId: z.uuid(),
    weekStart: LocalDate,
    /** Exclusive. */
    weekEnd: LocalDate,
    createdAt: z.iso.datetime(),
    totals: z.object({
      /** Questions with at least one vote (quick game excluded). */
      questions: z.number().int(),
      answers: z.number().int(),
      /** round(100 × answers / Σ members eligible per answered question), max 100. */
      participationPct: z.number().int(),
    }),
    /** Any award can be missing. Anonymous questions never count per person. */
    awards: z.array(WeeklyAwardEntry),
  })
  .meta({ id: 'WeeklyAwards' });
export type WeeklyAwards = z.infer<typeof WeeklyAwards>;

export const WeeklyAwardsList = z.object({ items: z.array(WeeklyAwards) }).meta({ id: 'WeeklyAwardsList' });
export type WeeklyAwardsList = z.infer<typeof WeeklyAwardsList>;

// ───────────── Member card ─────────────

export const MemberTitleKey = z.enum(TITLE_KEYS).meta({ id: 'MemberTitleKey' });

export const MemberCardTopWin = z
  .object({
    questionId: z.uuid(),
    /** Localised for the viewer. */
    text: z.string(),
    forDate: LocalDate,
    /** Share of voters who picked this member, 0–100. */
    percent: z.number().int(),
    votes: z.number().int(),
  })
  .meta({ id: 'MemberCardTopWin' });

export const MemberCard = z
  .object({
    member: MemberLite.extend({ role: z.enum(['ADMIN', 'MEMBER']), joinedAt: z.iso.datetime() }),
    /** Closed questions only; anonymous and quick game questions never count. */
    stats: z.object({
      votesReceived: z.number().int(),
      /** Questions this member won (ties included). */
      wins: z.number().int(),
      answers: z.number().int(),
      predictionHits: z.number().int(),
      /** Scored predictions (void ones excluded). */
      predictionTotal: z.number().int(),
      streak: z.number().int(),
      bestStreak: z.number().int(),
      weeklyAwards: z.number().int(),
      photoWins: z.number().int(),
    }),
    /** "Most often picked for": up to 5 won questions, highest percent first. */
    topWins: z.array(MemberCardTopWin),
    /** Titles this member currently holds (one holder per title in the group); texts live in the app. */
    titles: z.array(MemberTitleKey),
  })
  .meta({ id: 'MemberCard' });
export type MemberCard = z.infer<typeof MemberCard>;
