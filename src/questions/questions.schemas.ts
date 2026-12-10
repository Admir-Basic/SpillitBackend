import { z } from 'zod';

export const QuestionTypeSchema = z
  .enum([
    'PICK_ONE',
    'PICK_MANY',
    'YES_NO',
    'OPTIONS',
    'WOULD_YOU_RATHER',
    'DUEL_1V1',
    'TEAM_2V2',
    'PREDICT',
    'TEAMS',
    'ROLE',
    'CUSTOM',
    'WRITE',
  ])
  .meta({ id: 'QuestionType' });
export const QuestionStatusSchema = z.enum(['WAITING', 'OPEN', 'CLOSED']).meta({ id: 'QuestionStatus' });
/** QUICK = quick game question (PLAN §3.7) - only returned for the quick game itself, never as a slot or in history. */
export const QuestionSlotKindSchema = z.enum(['DAILY', 'PACK', 'CUSTOM', 'QUICK']).meta({ id: 'QuestionSlotKind' });
/** PLAN §3.6. LOCKED = group too small (fewer than minActiveMembers / pack minMembers). */
export const QuestionSlotStateSchema = z
  .enum(['READY', 'OPEN', 'ANSWERED', 'UPCOMING', 'EXHAUSTED', 'LOCKED'])
  .meta({ id: 'QuestionSlotState' });

export const MemberLite = z
  .object({ userId: z.uuid(), nickname: z.string(), avatarUrl: z.string().nullable() })
  .meta({ id: 'MemberLite' });
export type MemberLite = z.infer<typeof MemberLite>;

export const PackBrief = z
  .object({
    slug: z.string(),
    name: z.string(),
    emoji: z.string().nullable(),
    /** Uploaded icon image; shown instead of the emoji when set. */
    iconUrl: z.string().nullable().optional(),
    /** Gradient stops, e.g. ["#FF4F4F", "#FF9A3D"]. */
    color: z.array(z.string()).nullable(),
  })
  .meta({ id: 'PackBrief' });
export type PackBrief = z.infer<typeof PackBrief>;

export const QuestionOption = z
  .object({
    key: z.string(),
    /** member = one person, option = text/emoji answer (TEAMS: a team), team = TEAM_2V2 pair. */
    kind: z.enum(['member', 'option', 'team']),
    /** Member nickname, localised option label, or the pair's nicknames joined with ' & '. */
    label: z.string(),
    emoji: z.string().nullable(),
    userId: z.uuid().nullable(),
    avatarUrl: z.string().nullable(),
    /** TEAM_2V2: the two members of the pair; empty otherwise. */
    members: z.array(MemberLite),
  })
  .meta({ id: 'QuestionOption' });
export type QuestionOption = z.infer<typeof QuestionOption>;

export const QuestionResultOption = z
  .object({
    key: z.string(),
    votes: z.number().int(),
    percent: z.number().int(),
    /** Who picked this option. Always empty for anonymous questions. */
    voters: z.array(MemberLite),
  })
  .meta({ id: 'QuestionResultOption' });

export const QuestionResults = z
  .object({
    totalVotes: z.number().int(),
    /** Anonymous question with fewer than `minVotesToShow` votes: the aggregate is withheld. */
    hidden: z.boolean(),
    minVotesToShow: z.number().int(),
    options: z.array(QuestionResultOption),
    winnerKeys: z.array(z.string()),
    /** Current members who haven't voted yet ("8 of 10 answered" → tap). */
    notAnswered: z.array(MemberLite),
    /** TEAMS: where the majority put each member; empty for other types. */
    teamSplit: z.array(MemberLite.extend({ teamKey: z.string(), percent: z.number().int() })),
  })
  .meta({ id: 'QuestionResults' });
export type QuestionResults = z.infer<typeof QuestionResults>;

/** Aggregate of the predictions of one question (PLAN §3.9). */
export const PredictionStats = z
  .object({ total: z.number().int(), correct: z.number().int() })
  .meta({ id: 'PredictionStats' });
export type PredictionStats = z.infer<typeof PredictionStats>;

/** One written answer of a WRITE question (PLAN §3.14). */
export const WrittenAnswer = z
  .object({
    /**
     * Public id of the answer — use it for the like endpoints and for `POST /reports` (`targetType: ANSWER`).
     * It is an opaque UUID (not the database id), so it carries no information about when the answer was written.
     */
    id: z.uuid(),
    /** null once a moderator removed it (`removed: true`). */
    text: z.string().nullable(),
    /** Who wrote it. Always null on an anonymous question. */
    author: MemberLite.nullable(),
    /** "Best answer" votes. */
    likes: z.number().int(),
    likedByMe: z.boolean(),
    isMine: z.boolean(),
    /** Most likes (ties included, at least one like). Only set once the question is CLOSED. */
    isBest: z.boolean(),
    removed: z.boolean(),
    /** null on an anonymous question (the list order is then random but stable). */
    createdAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'WrittenAnswer' });
export type WrittenAnswer = z.infer<typeof WrittenAnswer>;

export const Question = z
  .object({
    id: z.uuid(),
    groupId: z.uuid(),
    slotKey: z.string(),
    kind: QuestionSlotKindSchema,
    forDate: z.iso.date(),
    status: QuestionStatusSchema,
    type: QuestionTypeSchema,
    /** null while WAITING — the text is only revealed by "Reveal question". */
    text: z.string().nullable(),
    isAnonymous: z.boolean(),
    multiSelect: z.boolean(),
    /** Empty while WAITING. */
    options: z.array(QuestionOption),
    pack: PackBrief.nullable(),
    revealedBy: MemberLite.nullable(),
    revealedAt: z.iso.datetime().nullable(),
    closesAt: z.iso.datetime().nullable(),
    answersCount: z.number().int(),
    /** Current member count of the group (quick game: players still in the group). */
    eligibleCount: z.number().int(),
    /** My selected option keys, null if I haven't voted. WRITE: `[]` once I sent my answer (the text is in `writtenAnswers`). */
    myAnswer: z.array(z.string()).nullable(),
    /** Only when I voted or the question is CLOSED (PLAN §3.1, §5.3). */
    results: QuestionResults.nullable(),
    /** TEAMS: members to split between the two teams (answer = "<userId>=<teamKey>" for each). Empty otherwise. */
    assignees: z.array(MemberLite),
    /** My 👍 (1) / 👎 (-1) rating, 0 = not rated. */
    myRating: z.number().int().min(-1).max(1),
    messagesCount: z.number().int(),
    /** Chat opens after my vote (or once the question is closed). */
    chatUnlocked: z.boolean(),
    /** "Nudge them 👉" is available: I voted, someone hasn't, voting open, I haven't nudged yet. */
    canNudge: z.boolean(),
    /** Own question (PLAN §3.5): who asked it. */
    author: MemberLite.nullable().optional(),
    /** Written by AI for this group (PLAN §3.15) — kind is CUSTOM, no author; the app shows an "AI" badge. */
    ai: z.boolean().optional(),
    /** Only in the answer response: coins this vote earned (+1, +5 first of the day, streak bonus). */
    coinsEarned: z.number().int().optional(),
    /** Quick game this question belongs to (kind QUICK). */
    quickGameId: z.uuid().nullable().optional(),
    /** "Pogodi ishod" (PLAN §3.9): this question accepts a prediction with the vote (feature on, not quick game, not TEAMS). */
    canPredict: z.boolean().optional(),
    /** Option key I predicted to win; null = no prediction (it cannot be added or changed after voting). */
    myPrediction: z.string().nullable().optional(),
    /** true = hit, false = miss, null = not scored yet or void (no votes / hidden anonymous aggregate). */
    predictionCorrect: z.boolean().nullable().optional(),
    /** The question is CLOSED and its predictions were scored (settled + `predictionCorrect: null` = void). */
    predictionSettled: z.boolean().optional(),
    /** "3 of 7 guessed it" - only once settled and the results are visible; never who predicted what. */
    predictionStats: PredictionStats.nullable().optional(),
    /**
     * Hot seat (PLAN §3.8) — only for questions of a HOT_SEAT quick game: the member the question is about and, once
     * the question is CLOSED, the option key(s) they chose themselves (null before that or if they did not vote).
     */
    hotSeat: z.object({ member: MemberLite, answer: z.array(z.string()).nullable() }).nullable().optional(),
    /**
     * WRITE questions (PLAN §3.14) only — null for every other type and while I may not see the answers (I have not
     * answered and the question is still open). Anonymous question: no authors; while `results.hidden` is true (too
     * few answers) the list holds only my own answer. `options` is empty and `results.options` / `winnerKeys` stay
     * empty for WRITE.
     */
    writtenAnswers: z.array(WrittenAnswer).nullable().optional(),
  })
  .meta({ id: 'Question' });
export type Question = z.infer<typeof Question>;

export const QuestionSummary = z
  .object({
    id: z.uuid(),
    status: QuestionStatusSchema,
    type: QuestionTypeSchema,
    text: z.string().nullable(),
    isAnonymous: z.boolean(),
    answersCount: z.number().int(),
    answeredByMe: z.boolean(),
    revealedBy: MemberLite.nullable(),
    messagesCount: z.number().int(),
    /** Own question: who asked it. */
    author: MemberLite.nullable().optional(),
    /** Written by AI for this group (PLAN §3.15). */
    ai: z.boolean().optional(),
  })
  .meta({ id: 'QuestionSummary' });
export type QuestionSummary = z.infer<typeof QuestionSummary>;

export const TodaySlot = z
  .object({
    slotKey: z.string(),
    kind: QuestionSlotKindSchema,
    state: QuestionSlotStateSchema,
    question: QuestionSummary.nullable(),
    pack: PackBrief.nullable(),
    /** When the next question for this slot arrives. */
    nextAt: z.iso.datetime().nullable(),
    /** LOCKED: how many more members are needed. */
    membersNeeded: z.number().int().nullable(),
  })
  .meta({ id: 'TodaySlot' });
export type TodaySlot = z.infer<typeof TodaySlot>;

export const TodayResponse = z
  .object({
    groupId: z.uuid(),
    forDate: z.iso.date(),
    isActive: z.boolean(),
    memberCount: z.number().int(),
    minActiveMembers: z.number().int(),
    nextAt: z.iso.datetime(),
    /** EVERY_DAY or WEEKDAYS (no new questions on Sat/Sun). */
    questionDays: z.enum(['EVERY_DAY', 'WEEKDAYS']).optional(),
    /** Free base pack: questions of the day used so far / available to this group. DAILY slot is EXHAUSTED when used up. */
    dailyPack: z.object({ used: z.number().int(), total: z.number().int() }).optional(),
    /** Question of the day first, then one slot per unlocked pack, then custom questions (PLAN §3.6). */
    slots: z.array(TodaySlot),
  })
  .meta({ id: 'TodayResponse' });
export type TodayResponse = z.infer<typeof TodayResponse>;

export const RateRequest = z.object({ value: z.union([z.literal(1), z.literal(-1)]) }).meta({ id: 'RateRequest' });
export type RateRequest = z.infer<typeof RateRequest>;

export const NudgeResult = z.object({ nudged: z.number().int() }).meta({ id: 'NudgeResult' });
export type NudgeResult = z.infer<typeof NudgeResult>;

export const AnswerRequest = z
  .object({
    /** Option keys. Leave out (or send `[]`) for a WRITE question. */
    choice: z.array(z.string().min(1).max(64)).max(30).default([]),
    /**
     * WRITE questions (PLAN §3.14): the written answer — trimmed, 1..`limits.writeAnswerMaxLength` characters, checked
     * against the banned words (400 `TEXT_NOT_ALLOWED`). It cannot be changed afterwards.
     */
    text: z.string().max(2000).optional(),
    /**
     * "Pogodi ishod" (PLAN §3.9): key of the option I think will win. Optional, sent with the vote, never changeable.
     * Ignored when the question does not take predictions (`canPredict: false`); rejected for a WRITE question.
     */
    prediction: z.string().min(1).max(64).nullable().optional(),
  })
  .meta({ id: 'AnswerRequest' });
export type AnswerRequest = z.infer<typeof AnswerRequest>;

export const HistoryQuery = z
  .object({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  });
export type HistoryQuery = z.infer<typeof HistoryQuery>;

export const HistoryItem = QuestionSummary.extend({
  forDate: z.iso.date(),
  slotKey: z.string(),
  kind: QuestionSlotKindSchema,
  pack: PackBrief.nullable(),
}).meta({ id: 'HistoryItem' });
export type HistoryItem = z.infer<typeof HistoryItem>;

export const HistoryResponse = z
  .object({ from: z.iso.date(), to: z.iso.date(), items: z.array(HistoryItem) })
  .meta({ id: 'HistoryResponse' });
export type HistoryResponse = z.infer<typeof HistoryResponse>;

/** Own question (PLAN §3.5, §4.9): MEMBERS = "Who of us…?" (pick a member), YES_NO, OPTIONS = 2–4 own answers. */
export const CustomQuestionRequest = z
  .object({
    kind: z.enum(['MEMBERS', 'YES_NO', 'OPTIONS']),
    text: z.string().trim().min(3).max(120),
    /** OPTIONS only: 2–4 answers. */
    options: z.array(z.string().trim().min(1).max(40)).min(2).max(4).optional(),
    isAnonymous: z.boolean().default(false),
    /** Client-generated, reused on retry — charged once. */
    idempotencyKey: z.string().min(8).max(64),
  })
  .meta({ id: 'CustomQuestionRequest' });
export type CustomQuestionRequest = z.infer<typeof CustomQuestionRequest>;

export const CustomQuestionResult = z
  .object({ questionId: z.uuid(), balance: z.number().int() })
  .meta({ id: 'CustomQuestionResult' });
export type CustomQuestionResult = z.infer<typeof CustomQuestionResult>;

export const StreakSaveResult = z
  .object({ streak: z.number().int(), balance: z.number().int(), paidCoins: z.number().int() })
  .meta({ id: 'StreakSaveResult' });
export type StreakSaveResult = z.infer<typeof StreakSaveResult>;
