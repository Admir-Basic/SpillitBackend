import { z } from 'zod';
import { PackCard } from '../packs/packs.schemas.js';
import {
  MemberLite,
  PackBrief,
  Question,
  QuestionOption,
  QuestionResults,
  QuestionTypeSchema,
} from '../questions/questions.schemas.js';

/** Quick game (PLAN §3.7) DTOs. */

export const QuickGameStatusSchema = z.enum(['LOBBY', 'PLAYING', 'FINISHED', 'CANCELLED']).meta({ id: 'QuickGameStatus' });

/** QUICK = "Party" pack made for quick games; REPLAY = a daily pack the group has fully played. */
export const QuickSourceKindSchema = z.enum(['QUICK', 'REPLAY']).meta({ id: 'QuickSourceKind' });

/** CLASSIC = any question of the pack; HOT_SEAT = every question is about one member (PLAN §3.8). */
export const QuickGameModeSchema = z.enum(['CLASSIC', 'HOT_SEAT']).meta({ id: 'QuickGameMode' });

export const QuickSource = z
  .object({
    /** Pack card with this group's status (`owned`, `lock`, `priceCoins`, `iapProductId` — unlock like any pack). */
    pack: PackCard,
    kind: QuickSourceKindSchema,
    /** A round can be started from it now (owned, not locked, has playable questions). */
    playable: z.boolean(),
    /** Questions of the pack this group hasn't played yet (a round prefers these, then the least recently played). */
    unplayedCount: z.number().int(),
    /** Questions of the pack playable in this group (age setting, member count). */
    totalCount: z.number().int(),
    /** Playable PREDICT questions — a hot seat round needs at least `QuickOverview.hotSeatMinQuestions` of them. */
    hotSeatCount: z.number().int().optional(),
  })
  .meta({ id: 'QuickSource' });
export type QuickSource = z.infer<typeof QuickSource>;

export const QuickSummaryQuestion = z
  .object({
    questionId: z.uuid(),
    /** 0-based position in the round. */
    index: z.number().int(),
    text: z.string(),
    type: QuestionTypeSchema,
    isAnonymous: z.boolean(),
    totalVotes: z.number().int(),
    /** Winning members (member questions, TEAM_2V2 pairs). Always empty for anonymous questions. */
    winners: z.array(MemberLite),
    /** Labels of the winning option(s) — nicknames for member options. Always empty for anonymous questions. */
    winnerLabels: z.array(z.string()),
  })
  .meta({ id: 'QuickSummaryQuestion' });

export const QuickSummary = z
  .object({
    questions: z.array(QuickSummaryQuestion),
    /** Member who got the most votes on member questions (anonymous questions don't count). */
    mostPicked: z.object({ member: MemberLite, count: z.number().int() }).nullable(),
    /** Player who most often voted for the eventual winner (anonymous questions don't count). */
    mostInSync: z.object({ member: MemberLite, matches: z.number().int() }).nullable(),
    /** Answers per player, most first. */
    answersByPlayer: z.array(z.object({ member: MemberLite, answers: z.number().int() })),
    /**
     * HOT_SEAT only — "who knows you best": per player (never the target) on how many questions they chose the same
     * as the target; `total` = questions the target answered. Best first.
     */
    knowsBest: z.array(z.object({ member: MemberLite, matches: z.number().int(), total: z.number().int() })).optional(),
  })
  .meta({ id: 'QuickSummary' });
export type QuickSummary = z.infer<typeof QuickSummary>;

export const QuickGameState = z
  .object({
    id: z.uuid(),
    groupId: z.uuid(),
    status: QuickGameStatusSchema,
    kind: QuickSourceKindSchema,
    pack: PackBrief,
    host: MemberLite,
    /** Joined players who are still in the group + guests the host hasn't removed (see `guestIds`), in join order. */
    players: z.array(MemberLite),
    meJoined: z.boolean(),
    /** I am the host / group admin (only they can start, reveal, go next and end). */
    canControl: z.boolean(),
    /** Questions in this round. */
    questionCount: z.number().int(),
    /** 0-based index of the current question; -1 in the lobby. */
    currentIndex: z.number().int(),
    /**
     * The current question (PLAYING only) — the same DTO as GET /questions/:qid, answered with the normal answer
     * endpoint. Results: after my vote, or for everyone once it is CLOSED (everyone voted / admin revealed).
     */
    current: Question.nullable(),
    /** Votes on the current question. */
    answeredCount: z.number().int(),
    playersCount: z.number().int(),
    createdAt: z.iso.datetime(),
    startedAt: z.iso.datetime().nullable(),
    finishedAt: z.iso.datetime().nullable(),
    /** FINISHED only. */
    summary: QuickSummary.nullable(),
    mode: QuickGameModeSchema.optional(),
    /** HOT_SEAT: the member every question is about. */
    target: MemberLite.nullable().optional(),
    /** Guests (PLAN §3.12): new guests can join through `joinUrl` right now. */
    guestsEnabled: z.boolean().optional(),
    /** Web link for guests (show it as a QR code); null while guests are off. */
    joinUrl: z.string().nullable().optional(),
    /** Which of `players` are guests (not members of the group; the admin can remove them). */
    guestIds: z.array(z.uuid()).optional(),
    /** TV screen (PLAN §3.17): spectator web page for this game; null unless guests are on and `features.tvScreen`. */
    screenUrl: z.string().nullable().optional(),
  })
  .meta({ id: 'QuickGameState' });
export type QuickGameState = z.infer<typeof QuickGameState>;

export const QuickGameBrief = z
  .object({
    id: z.uuid(),
    status: QuickGameStatusSchema,
    pack: PackBrief,
    host: MemberLite,
    /** Questions actually played. */
    questionsPlayed: z.number().int(),
    playersCount: z.number().int(),
    createdAt: z.iso.datetime(),
    finishedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'QuickGameBrief' });
export type QuickGameBrief = z.infer<typeof QuickGameBrief>;

export const QuickOverview = z
  .object({
    /** The group's LOBBY / PLAYING game, if any (one at a time). */
    activeGame: QuickGameState.nullable(),
    /** QUICK packs (owned or not — offer unlocking) first, then replayable daily packs. */
    sources: z.array(QuickSource),
    /** Last 5 finished games, newest first. */
    recent: z.array(QuickGameBrief),
    /** I can host (group admin). */
    canHost: z.boolean(),
    /** Allowed round sizes. */
    questionCounts: z.array(z.number().int()),
    /** Players needed to start. */
    minPlayers: z.number().int(),
    /** A source can be played as a hot seat round when its `hotSeatCount` is at least this. */
    hotSeatMinQuestions: z.number().int().optional(),
  })
  .meta({ id: 'QuickOverview' });
export type QuickOverview = z.infer<typeof QuickOverview>;

export const CreateQuickGameRequest = z
  .object({
    packSlug: z.string().min(1).max(64),
    /** 5, 10 or 15 (capped by the pack's playable questions). */
    questionCount: z.union([z.literal(5), z.literal(10), z.literal(15)]),
    /** Default CLASSIC. */
    mode: QuickGameModeSchema.optional(),
    /** HOT_SEAT: the member in the hot seat (a current member of the group; may be the admin). */
    targetUserId: z.uuid().optional(),
  })
  .meta({ id: 'CreateQuickGameRequest' });
export type CreateQuickGameRequest = z.infer<typeof CreateQuickGameRequest>;

// ───────────── Guests (PLAN §3.12) ─────────────

export const SetQuickGuestsRequest = z.object({ enabled: z.boolean() }).meta({ id: 'SetQuickGuestsRequest' });
export type SetQuickGuestsRequest = z.infer<typeof SetQuickGuestsRequest>;

export const JoinQuickAsGuestRequest = z
  .object({ nickname: z.string().trim().min(2).max(20) })
  .meta({ id: 'JoinQuickAsGuestRequest' });
export type JoinQuickAsGuestRequest = z.infer<typeof JoinQuickAsGuestRequest>;

/**
 * What a guest (web, no app) sees of the one game they joined: the same as QuickGameState minus everything about the
 * group (no group id, no join link, no controls).
 */
export const QuickGuestState = z
  .object({
    id: z.uuid(),
    status: QuickGameStatusSchema,
    kind: QuickSourceKindSchema,
    mode: QuickGameModeSchema,
    pack: PackBrief,
    host: MemberLite,
    /** Active players (members + guests), in join order. Empty once I was removed. */
    players: z.array(MemberLite),
    guestIds: z.array(z.uuid()),
    /** HOT_SEAT: the member every question is about. */
    target: MemberLite.nullable(),
    /** Always false — only the group admin controls the game. */
    canControl: z.boolean(),
    questionCount: z.number().int(),
    currentIndex: z.number().int(),
    /** Current question (PLAYING only). Results after my vote or once it is CLOSED. */
    current: Question.nullable(),
    answeredCount: z.number().int(),
    playersCount: z.number().int(),
    startedAt: z.iso.datetime().nullable(),
    finishedAt: z.iso.datetime().nullable(),
    /** FINISHED only. */
    summary: QuickSummary.nullable(),
    me: z.object({ userId: z.uuid(), nickname: z.string() }),
    /** The host removed me: nothing more of the game is returned. */
    removed: z.boolean(),
    /** The group's invite link — only once the game is FINISHED ("install the app and join the group"). */
    inviteUrl: z.string().nullable(),
  })
  .meta({ id: 'QuickGuestState' });
export type QuickGuestState = z.infer<typeof QuickGuestState>;

// ───────────── TV screen (PLAN §3.17) ─────────────

export const QuickScreenPlayer = MemberLite.extend({
  /** Playing through the web link (not a member of the group). */
  isGuest: z.boolean(),
  /** Has voted on the current question (never what they voted). Always false outside a question. */
  answered: z.boolean(),
}).meta({ id: 'QuickScreenPlayer' });

export const QuickScreenQuestion = z
  .object({
    id: z.uuid(),
    /** OPEN = voting; CLOSED = everyone voted / the host revealed → `results` are set. */
    status: z.enum(['OPEN', 'CLOSED']),
    type: QuestionTypeSchema,
    text: z.string(),
    isAnonymous: z.boolean(),
    multiSelect: z.boolean(),
    /** Options exactly as the players see them. */
    options: z.array(QuestionOption),
    /** TEAMS: members being split between the two teams; empty otherwise. */
    assignees: z.array(MemberLite),
    answeredCount: z.number().int(),
    /** Active players expected to vote. */
    expectedCount: z.number().int(),
    /** Only once the question is CLOSED. Anonymous questions: `voters` always empty, aggregate may be `hidden`. */
    results: QuestionResults.nullable(),
    /** HOT_SEAT, once CLOSED: the option key(s) the target chose; null otherwise or if they did not vote. */
    hotSeatAnswer: z.array(z.string()).nullable(),
  })
  .meta({ id: 'QuickScreenQuestion' });

/**
 * Spectator screen of a quick game (`/tv/<code>`, no auth): only what a guest of the game could see anyway — never
 * results before the question is closed, never who voted what on anonymous questions, nothing else about the group.
 */
export const QuickScreenState = z
  .object({
    /** The game's join code (same as in the guest link). */
    code: z.string(),
    /** Guest link for the QR code; null once the game is over. */
    joinUrl: z.string().nullable(),
    status: QuickGameStatusSchema,
    mode: QuickGameModeSchema,
    /** HOT_SEAT: the member every question is about. */
    target: MemberLite.nullable(),
    groupName: z.string(),
    pack: PackBrief,
    questionCount: z.number().int(),
    /** 0-based index of the current question; -1 in the lobby. */
    currentIndex: z.number().int(),
    /** Active players (members + guests), in join order. */
    players: z.array(QuickScreenPlayer),
    playersCount: z.number().int(),
    /** PLAYING only. */
    current: QuickScreenQuestion.nullable(),
    /** FINISHED only — the same summary the players get. */
    summary: QuickSummary.nullable(),
  })
  .meta({ id: 'QuickScreenState' });
export type QuickScreenState = z.infer<typeof QuickScreenState>;
