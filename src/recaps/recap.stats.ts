import type { I18nText } from '../common/i18n.js';
import type { QuestionType } from '../generated/prisma/enums.js';
import type { StoredOption } from '../questions/render.js';
import { tally } from '../questions/results.js';

/**
 * Monthly recap (PLAN §3.4). Pure aggregation over one period — unit-tested in recap.stats.spec.ts.
 * Only user ids are stored (no nicknames): names/avatars are resolved when the recap is read, so a member who left or
 * deleted their account shows up as "former member". Anonymous questions never feed per-person stats.
 */

export const RECAP_VERSION = 1;
export const RECAP_PERIOD_DAYS = 30;
/** fastestVoter needs at least this many timed answers. */
export const FASTEST_MIN_ANSWERS = 3;
export const TOP_QUESTIONS = 3;

export interface RecapQuestionInput {
  id: string;
  forDate: Date;
  type: QuestionType;
  isAnonymous: boolean;
  options: StoredOption[];
  renderedText: I18nText;
  /** revealedAt ?? openedAt — when the question became answerable. */
  startedAt: Date;
  messagesCount: number;
  answers: { userId: string; choice: string[]; createdAt: Date }[];
  ratings: number[];
}

export interface RecapMessageInput {
  /** Author; null = deleted account. */
  userId: string | null;
  isAnonymousQuestion: boolean;
  reactions: number;
}

export interface RecapMemberInput {
  userId: string;
  joinedAt: Date;
  leftAt: Date | null;
  streak: number;
  bestStreak: number;
}

export type RecapWinner =
  | { kind: 'member'; userId: string }
  | { kind: 'option'; label: I18nText; emoji: string | null }
  | { kind: 'team'; userIds: string[] };

export interface RecapTopQuestion {
  questionId: string;
  forDate: string;
  type: QuestionType;
  isAnonymous: boolean;
  renderedText: I18nText;
  rating: number;
  messagesCount: number;
  totalVotes: number;
  /** Empty for anonymous and TEAMS questions. */
  winners: RecapWinner[];
}

export interface RecapUserCount {
  userId: string;
  count: number;
}

/** What Recap.data holds (JSON). */
export interface RecapData {
  version: number;
  questionsAnswered: number;
  totalVotes: number;
  messages: number;
  /**
   * round(100 × totalVotes / Σ eligible members per answered question), capped at 100. A member is eligible for a
   * question when they had joined before it started and had not left by then.
   */
  participationPct: number;
  mostPicked: RecapUserCount | null;
  mostWins: RecapUserCount | null;
  fastestVoter: { userId: string; medianSeconds: number; answers: number } | null;
  longestStreak: { userId: string; days: number } | null;
  chattiest: RecapUserCount | null;
  mostReactions: RecapUserCount | null;
  topQuestions: RecapTopQuestion[];
}

/** Member options of a non-anonymous question; null when the question is not about members. TEAMS is excluded. */
function memberKeys(q: RecapQuestionInput): Set<string> | null {
  if (q.isAnonymous || q.type === 'TEAMS' || q.type === 'WRITE') return null;
  const keys = q.options.filter((o) => o.kind === 'member').map((o) => o.key);
  return keys.length ? new Set(keys) : null;
}

/** Highest count; ties → smaller user id (deterministic). Zero counts never win. */
function top(counts: Map<string, number>): RecapUserCount | null {
  let best: RecapUserCount | null = null;
  for (const [userId, count] of counts) {
    if (count <= 0) continue;
    if (!best || count > best.count || (count === best.count && userId < best.userId)) best = { userId, count };
  }
  return best;
}

const bump = (m: Map<string, number>, key: string, by = 1) => m.set(key, (m.get(key) ?? 0) + by);

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

function winnersOf(q: RecapQuestionInput): RecapWinner[] {
  if (q.isAnonymous || q.type === 'TEAMS' || q.type === 'WRITE') return [];
  const t = tally(q.options, q.answers, { isAnonymous: false, anonymousMinVotes: 0 });
  const byKey = new Map(q.options.map((o) => [o.key, o]));
  return t.winnerKeys.flatMap((key): RecapWinner[] => {
    const o = byKey.get(key);
    if (!o) return [];
    if (o.kind === 'member') return [{ kind: 'member', userId: o.userId }];
    if (o.kind === 'team') return [{ kind: 'team', userIds: o.members.map((m) => m.userId) }];
    return [{ kind: 'option', label: o.label, emoji: o.emoji }];
  });
}

export function computeRecap(input: {
  questions: RecapQuestionInput[];
  messages: RecapMessageInput[];
  members: RecapMemberInput[];
}): RecapData | null {
  const answered = input.questions.filter((q) => q.answers.length > 0);
  if (answered.length === 0) return null;

  const totalVotes = answered.reduce((s, q) => s + q.answers.length, 0);
  const eligible = answered.reduce((s, q) => {
    const n = input.members.filter((m) => m.joinedAt <= q.startedAt && (!m.leftAt || m.leftAt > q.startedAt)).length;
    return s + Math.max(n, 1);
  }, 0);
  const participationPct = Math.min(100, Math.round((totalVotes / eligible) * 100));

  const picked = new Map<string, number>();
  const wins = new Map<string, number>();
  const delays = new Map<string, number[]>();
  for (const q of answered) {
    if (q.isAnonymous) continue;
    for (const a of q.answers) {
      const ms = a.createdAt.getTime() - q.startedAt.getTime();
      if (ms >= 0) delays.set(a.userId, [...(delays.get(a.userId) ?? []), ms]);
    }
    const keys = memberKeys(q);
    if (!keys) continue;
    for (const a of q.answers) for (const k of new Set(a.choice)) if (keys.has(k)) bump(picked, k);
    const t = tally(q.options, q.answers, { isAnonymous: false, anonymousMinVotes: 0 });
    for (const k of t.winnerKeys) if (keys.has(k)) bump(wins, k);
  }

  let fastestVoter: RecapData['fastestVoter'] = null;
  for (const [userId, list] of delays) {
    if (list.length < FASTEST_MIN_ANSWERS) continue;
    const medianSeconds = Math.round(median(list) / 1000);
    if (
      !fastestVoter ||
      medianSeconds < fastestVoter.medianSeconds ||
      (medianSeconds === fastestVoter.medianSeconds && userId < fastestVoter.userId)
    ) {
      fastestVoter = { userId, medianSeconds, answers: list.length };
    }
  }

  const streaks = new Map(
    input.members.filter((m) => !m.leftAt).map((m) => [m.userId, Math.max(m.streak, m.bestStreak)] as const),
  );
  const bestStreak = top(streaks);

  const chat = new Map<string, number>();
  const reactions = new Map<string, number>();
  for (const m of input.messages) {
    if (!m.userId || m.isAnonymousQuestion) continue;
    bump(chat, m.userId);
    if (m.reactions > 0) bump(reactions, m.userId, m.reactions);
  }

  const topQuestions = answered
    .map((q) => ({ q, rating: q.ratings.reduce((s, v) => s + v, 0) }))
    .sort(
      (a, b) =>
        b.rating - a.rating ||
        b.q.messagesCount - a.q.messagesCount ||
        b.q.answers.length - a.q.answers.length ||
        a.q.forDate.getTime() - b.q.forDate.getTime(),
    )
    .slice(0, TOP_QUESTIONS)
    .map(({ q, rating }) => ({
      questionId: q.id,
      forDate: q.forDate.toISOString().slice(0, 10),
      type: q.type,
      isAnonymous: q.isAnonymous,
      renderedText: q.renderedText,
      rating,
      messagesCount: q.messagesCount,
      totalVotes: q.answers.length,
      winners: winnersOf(q),
    }));

  return {
    version: RECAP_VERSION,
    questionsAnswered: answered.length,
    totalVotes,
    messages: input.messages.length,
    participationPct,
    mostPicked: top(picked),
    mostWins: top(wins),
    fastestVoter,
    longestStreak: bestStreak ? { userId: bestStreak.userId, days: bestStreak.count } : null,
    chattiest: top(chat),
    mostReactions: top(reactions),
    topQuestions,
  };
}

/**
 * Period n (n ≥ 1) of a group = [anchor + 30·(n−1), anchor + 30·n). Returns the latest period that has fully ended by
 * the group-local `today`, or null while the first one is still running.
 */
export function latestFinishedPeriod(anchor: Date, today: Date): { start: Date; end: Date } | null {
  const day = 86_400_000;
  const n = Math.floor((today.getTime() - anchor.getTime()) / day / RECAP_PERIOD_DAYS);
  if (n < 1) return null;
  const end = new Date(anchor.getTime() + n * RECAP_PERIOD_DAYS * day);
  return { start: new Date(end.getTime() - RECAP_PERIOD_DAYS * day), end };
}
