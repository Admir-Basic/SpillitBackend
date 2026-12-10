import type { QuestionType } from '../generated/prisma/enums.js';
import { addDays } from '../common/time.js';
import type { StoredOption } from '../questions/render.js';
import { tally } from '../questions/results.js';
import type { StoredPairAward } from './rivalry.stats.js';

/**
 * Weekly awards (PLAN §3.10). Pure aggregation over one week (Monday..Sunday, group-local) — unit-tested in
 * awards.stats.spec.ts. Like the recap, only user ids are stored; names/avatars are resolved when the awards are read.
 * Anonymous questions never feed per-person stats (quick game questions are never passed in at all).
 */

export const AWARDS_VERSION = 1;
/** Scheduled awards need at least this many questions with votes in the week. */
export const WEEKLY_MIN_QUESTIONS = 3;
/** "In sync" only counts questions with at least this many votes (a single voter always agrees with themselves). */
export const IN_SYNC_MIN_VOTES = 2;

export const AWARD_KEYS = ['star', 'inSync', 'oracle', 'alwaysThere', 'chatterbox', 'photo'] as const;
export type AwardKey = (typeof AWARD_KEYS)[number];

export interface AwardQuestionInput {
  id: string;
  type: QuestionType;
  isAnonymous: boolean;
  options: StoredOption[];
  /** revealedAt ?? openedAt — when the question became answerable. */
  startedAt: Date;
  answers: { userId: string; choice: string[]; createdAt: Date; predictionCorrect: boolean | null }[];
}

export interface AwardMessageInput {
  /** Author; null = deleted account. */
  userId: string | null;
  isAnonymousQuestion: boolean;
}

export interface AwardMemberInput {
  userId: string;
  joinedAt: Date;
  leftAt: Date | null;
}

export interface StoredAward {
  key: AwardKey;
  userId: string;
  /** star: votes received · inSync: times with the winner · oracle: hits · alwaysThere: answers · chatterbox: messages · photo: votes for the photo. */
  value: number;
}

/** What WeeklyAward.data holds (JSON). */
export interface WeeklyAwardsData {
  version: number;
  totals: {
    /** Questions with at least one vote. */
    questions: number;
    answers: number;
    /** round(100 × answers / Σ members eligible per answered question), max 100 (same rule as the recap). */
    participationPct: number;
  };
  awards: StoredAward[];
  /** Rivals and duos (PLAN §3.19): `duo`, `fan`, `rivals`. Missing in awards stored before the feature (or with it off). */
  pairs?: StoredPairAward[];
}

const bump = (m: Map<string, number>, key: string, by = 1) => m.set(key, (m.get(key) ?? 0) + by);

/** Highest count; ties → `tieBreak` (lower wins), then the smaller user id (deterministic). Zero counts never win. */
function top(counts: Map<string, number>, tieBreak?: (userId: string) => number): { userId: string; count: number } | null {
  let best: { userId: string; count: number } | null = null;
  for (const [userId, count] of counts) {
    if (count <= 0) continue;
    if (!best || count > best.count) best = { userId, count };
    else if (count === best.count) {
      const diff = tieBreak ? tieBreak(userId) - tieBreak(best.userId) : 0;
      if (diff < 0 || (diff === 0 && userId < best.userId)) best = { userId, count };
    }
  }
  return best;
}

export interface QuestionOutcome {
  /** Votes each member received — only for member options of a non-anonymous, non-TEAMS question. */
  votesFor: Map<string, number>;
  /** Winning option keys (ties included); empty for anonymous and TEAMS questions. */
  winnerKeys: string[];
  /** Members among the winners. */
  winnerUserIds: string[];
  /** Voters who picked a winning option (only when the question has ≥ IN_SYNC_MIN_VOTES votes). */
  inSyncUserIds: string[];
  /** Share of voters per option key, 0–100. */
  percentByKey: Map<string, number>;
  votesByKey: Map<string, number>;
}

/** Per-person facts of one question, shared by the weekly awards and the member card. Anonymous → all empty. */
export function questionOutcome(q: {
  type: QuestionType;
  isAnonymous: boolean;
  options: StoredOption[];
  answers: { userId: string; choice: string[] }[];
}): QuestionOutcome {
  const out: QuestionOutcome = {
    votesFor: new Map(),
    winnerKeys: [],
    winnerUserIds: [],
    inSyncUserIds: [],
    percentByKey: new Map(),
    votesByKey: new Map(),
  };
  // WRITE (PLAN §3.14) has no options, so nobody is picked and nothing wins.
  if (q.isAnonymous || q.type === 'TEAMS' || q.type === 'WRITE') return out;

  const t = tally(q.options, q.answers, { isAnonymous: false, anonymousMinVotes: 0 });
  const memberByKey = new Map(q.options.flatMap((o) => (o.kind === 'member' ? [[o.key, o.userId] as const] : [])));
  for (const o of t.options) {
    out.percentByKey.set(o.key, o.percent);
    out.votesByKey.set(o.key, o.votes);
    const userId = memberByKey.get(o.key);
    if (userId && o.votes > 0) bump(out.votesFor, userId, o.votes);
  }
  out.winnerKeys = t.winnerKeys;
  out.winnerUserIds = t.winnerKeys.flatMap((k) => memberByKey.get(k) ?? []);
  if (t.totalVotes >= IN_SYNC_MIN_VOTES && t.winnerKeys.length > 0) {
    const winners = new Set(t.winnerKeys);
    out.inSyncUserIds = q.answers.filter((a) => a.choice.some((c) => winners.has(c))).map((a) => a.userId);
  }
  return out;
}

export function computeWeeklyAwards(
  input: {
    questions: AwardQuestionInput[];
    messages: AwardMessageInput[];
    members: AwardMemberInput[];
    /** Winner of the photo challenge that closed in the week (PLAN §3.13), if any. */
    photo: { userId: string; votes: number } | null;
  },
  opts: { minQuestions?: number } = {},
): WeeklyAwardsData | null {
  const answered = input.questions.filter((q) => q.answers.length > 0);
  if (answered.length < Math.max(1, opts.minQuestions ?? WEEKLY_MIN_QUESTIONS)) return null;

  const answers = answered.reduce((s, q) => s + q.answers.length, 0);
  const eligible = answered.reduce((s, q) => {
    const n = input.members.filter((m) => m.joinedAt <= q.startedAt && (!m.leftAt || m.leftAt > q.startedAt)).length;
    return s + Math.max(n, 1);
  }, 0);

  const star = new Map<string, number>();
  const inSync = new Map<string, number>();
  const oracle = new Map<string, number>();
  const given = new Map<string, number>();
  const delay = new Map<string, number>();
  for (const q of answered) {
    if (q.isAnonymous) continue;
    for (const a of q.answers) {
      bump(given, a.userId);
      bump(delay, a.userId, Math.max(0, a.createdAt.getTime() - q.startedAt.getTime()));
      if (a.predictionCorrect === true) bump(oracle, a.userId);
    }
    const o = questionOutcome(q);
    for (const [userId, votes] of o.votesFor) bump(star, userId, votes);
    for (const userId of o.inSyncUserIds) bump(inSync, userId);
  }

  const chat = new Map<string, number>();
  for (const m of input.messages) {
    if (m.userId && !m.isAnonymousQuestion) bump(chat, m.userId);
  }

  const awards: StoredAward[] = [];
  const add = (key: AwardKey, best: { userId: string; count: number } | null) => {
    if (best) awards.push({ key, userId: best.userId, value: best.count });
  };
  add('star', top(star));
  add('inSync', top(inSync));
  add('oracle', top(oracle));
  // Tie on the number of answers → whoever answers faster on average.
  add('alwaysThere', top(given, (userId) => (delay.get(userId) ?? 0) / (given.get(userId) ?? 1)));
  add('chatterbox', top(chat));
  if (input.photo) awards.push({ key: 'photo', userId: input.photo.userId, value: input.photo.votes });

  return {
    version: AWARDS_VERSION,
    totals: { questions: answered.length, answers, participationPct: Math.min(100, Math.round((answers / eligible) * 100)) },
    awards,
  };
}

/** Monday of the week the group-local `date` (UTC midnight) falls in. */
export function weekStartOf(date: Date): Date {
  return addDays(date, -((date.getUTCDay() + 6) % 7));
}

/**
 * Which week's awards are due on the group-local `today`: on Sunday once the awards hour has passed → the week ending
 * today; on Monday → the week that just ended (catch-up if the worker missed Sunday evening). Otherwise null.
 */
export function dueWeekStart(today: Date, awardsHourPassed: boolean): Date | null {
  const dow = today.getUTCDay();
  if (dow === 0 && awardsHourPassed) return addDays(today, -6);
  if (dow === 1) return addDays(today, -7);
  return null;
}
