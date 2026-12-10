import type { I18nText } from '../common/i18n.js';
import type { QuestionType } from '../generated/prisma/enums.js';
import type { StoredOption } from '../questions/render.js';
import { tally } from '../questions/results.js';
import type { RecapUserCount, RecapWinner } from './recap.stats.js';

/**
 * Year in review (PLAN §3.16). Pure aggregation over one calendar year of CLOSED questions — unit-tested in
 * year-recap.stats.spec.ts. Like the monthly recap, only user ids + numbers are stored (names are resolved on read).
 * Anonymous questions never feed anything that depends on HOW someone voted (most picked, best pair, closest /
 * most one-sided question); they only count as a question, as votes and as "an answer was given".
 */

export const YEAR_RECAP_VERSION = 1;
/** The scheduled run needs at least this many closed questions in the year. */
export const YEAR_MIN_CLOSED_QUESTIONS = 20;
/** Group-local hour on 1 January from which the recap is generated. */
export const YEAR_RECAP_HOUR = 10;
/** Days in January (1..N) on which the worker still catches up a missing recap. */
export const YEAR_RECAP_CATCH_UP_DAYS = 7;
/** Best pair: the two members must have answered at least this many of the same (non-anonymous) questions. */
export const PAIR_MIN_SHARED = 3;
/** Closest / most one-sided question needs at least this many votes. */
export const OUTCOME_MIN_VOTES = 3;
/** A streak shorter than this is not worth a slide. */
export const STREAK_MIN_DAYS = 2;

export interface YearQuestionInput {
  id: string;
  /** Group-local date (UTC midnight). */
  forDate: Date;
  type: QuestionType;
  isAnonymous: boolean;
  /** The question of the day (slot "DAILY") — the only one that counts for streaks. */
  isDaily: boolean;
  options: StoredOption[];
  renderedText: I18nText;
  /** `choice` = selected option keys; empty for types without options (WRITE, TEAMS assignment objects). */
  answers: { userId: string; choice: string[] }[];
}

export interface YearQuestionStat {
  questionId: string;
  forDate: string;
  type: QuestionType;
  renderedText: I18nText;
  totalVotes: number;
  /** Share of voters on the winning option, 0–100. */
  topPct: number;
  /** (votes of #1 − votes of #2) / voters, 0–100. */
  marginPct: number;
  winners: RecapWinner[];
}

export interface YearPair {
  /** Sorted. */
  userIds: [string, string];
  /** Questions where both picked exactly the same. */
  matches: number;
  /** Questions both answered. */
  shared: number;
}

/** What Recap.data holds for kind = YEAR (JSON). */
export interface YearRecapData {
  version: number;
  year: number;
  /** Closed questions with at least one vote. */
  questions: number;
  totalVotes: number;
  messages: number;
  mostPicked: RecapUserCount | null;
  /** Most answers given. */
  mostActive: RecapUserCount | null;
  /** Longest run of consecutive questions of the day answered within the year. */
  longestStreak: { userId: string; days: number } | null;
  /** 1–12. */
  busiestMonth: { month: number; votes: number } | null;
  closestQuestion: YearQuestionStat | null;
  mostOneSided: YearQuestionStat | null;
  bestPair: YearPair | null;
  /** Photo challenge wins per member, most first. */
  photoWins: RecapUserCount[];
}

const bump = (m: Map<string, number>, key: string, by = 1) => m.set(key, (m.get(key) ?? 0) + by);

/** Highest count; ties → smaller user id (deterministic). Zero counts never win. */
function top(counts: Map<string, number>): RecapUserCount | null {
  let best: RecapUserCount | null = null;
  for (const [userId, count] of counts) {
    if (count <= 0) continue;
    if (!best || count > best.count || (count === best.count && userId < best.userId)) best = { userId, count };
  }
  return best;
}

/** Types whose answers are not a set of option keys with a winner. */
const hasOptionWinner = (q: YearQuestionInput) => q.type !== 'WRITE' && q.type !== 'TEAMS';
/** May this question feed stats that depend on who picked what? */
const personal = (q: YearQuestionInput) => !q.isAnonymous && hasOptionWinner(q);

function winnersOf(q: YearQuestionInput, winnerKeys: string[]): RecapWinner[] {
  const byKey = new Map(q.options.map((o) => [o.key, o]));
  return winnerKeys.flatMap((key): RecapWinner[] => {
    const o = byKey.get(key);
    if (!o) return [];
    if (o.kind === 'member') return [{ kind: 'member', userId: o.userId }];
    if (o.kind === 'team') return [{ kind: 'team', userIds: o.members.map((m) => m.userId) }];
    return [{ kind: 'option', label: o.label, emoji: o.emoji }];
  });
}

/**
 * Two members whose picks matched most often on non-anonymous questions (PLAN §3.19 rule: min 3 shared questions,
 * anonymous never counted). A match = exactly the same set of option keys. Ties → higher match rate → smaller ids.
 */
export function bestPair(questions: YearQuestionInput[], minShared = PAIR_MIN_SHARED): YearPair | null {
  const pairs = new Map<string, { a: string; b: string; matches: number; shared: number }>();
  for (const q of questions) {
    if (!personal(q)) continue;
    const picks = q.answers
      .filter((a) => a.choice.length > 0)
      .map((a) => ({ userId: a.userId, key: [...new Set(a.choice)].sort().join('\u0000') }))
      .sort((x, y) => (x.userId < y.userId ? -1 : 1));
    for (let i = 0; i < picks.length; i++) {
      for (let j = i + 1; j < picks.length; j++) {
        const a = picks[i]!;
        const b = picks[j]!;
        if (a.userId === b.userId) continue;
        const id = `${a.userId}:${b.userId}`;
        const row = pairs.get(id) ?? { a: a.userId, b: b.userId, matches: 0, shared: 0 };
        row.shared++;
        if (a.key === b.key) row.matches++;
        pairs.set(id, row);
      }
    }
  }
  let best: { a: string; b: string; matches: number; shared: number } | null = null;
  for (const p of pairs.values()) {
    if (p.shared < minShared || p.matches === 0) continue;
    if (!best) {
      best = p;
      continue;
    }
    const rate = p.matches * best.shared - best.matches * p.shared; // > 0 → p has the higher match rate
    if (
      p.matches > best.matches ||
      (p.matches === best.matches && (rate > 0 || (rate === 0 && `${p.a}:${p.b}` < `${best.a}:${best.b}`)))
    ) {
      best = p;
    }
  }
  return best ? { userIds: [best.a, best.b], matches: best.matches, shared: best.shared } : null;
}

/** Longest run of consecutive questions of the day a member answered (a missed one ends the run). */
export function longestDailyRun(questions: YearQuestionInput[]): { userId: string; days: number } | null {
  const daily = questions.filter((q) => q.isDaily).sort((a, b) => a.forDate.getTime() - b.forDate.getTime());
  const run = new Map<string, number>();
  const best = new Map<string, number>();
  for (const q of daily) {
    const voted = new Set(q.answers.map((a) => a.userId));
    for (const userId of run.keys()) if (!voted.has(userId)) run.set(userId, 0);
    for (const userId of voted) {
      const n = (run.get(userId) ?? 0) + 1;
      run.set(userId, n);
      if (n > (best.get(userId) ?? 0)) best.set(userId, n);
    }
  }
  const t = top(best);
  return t && t.count >= STREAK_MIN_DAYS ? { userId: t.userId, days: t.count } : null;
}

export function computeYearRecap(
  input: {
    year: number;
    /** Every CLOSED question of the year (also the ones nobody answered — they break streaks). */
    questions: YearQuestionInput[];
    /** Chat messages on those questions. */
    messages: number;
    /** One user id per photo challenge won. */
    photoWinnerIds: string[];
  },
  opts: { minClosedQuestions?: number } = {},
): YearRecapData | null {
  if (input.questions.length < (opts.minClosedQuestions ?? YEAR_MIN_CLOSED_QUESTIONS)) return null;
  const answered = input.questions.filter((q) => q.answers.length > 0);
  if (answered.length === 0) return null;

  const picked = new Map<string, number>();
  const active = new Map<string, number>();
  const months = new Map<number, number>();
  const outcomes: { q: YearQuestionInput; stat: YearQuestionStat }[] = [];

  for (const q of answered) {
    const month = q.forDate.getUTCMonth() + 1;
    months.set(month, (months.get(month) ?? 0) + q.answers.length);
    for (const a of q.answers) bump(active, a.userId);
    if (!personal(q)) continue;

    const memberKeys = new Set(q.options.filter((o) => o.kind === 'member').map((o) => o.key));
    for (const a of q.answers) for (const k of new Set(a.choice)) if (memberKeys.has(k)) bump(picked, k);

    if (q.options.length < 2 || q.answers.length < OUTCOME_MIN_VOTES) continue;
    const t = tally(q.options, q.answers, { isAnonymous: false, anonymousMinVotes: 0 });
    const first = t.options[0];
    if (!first || first.votes === 0) continue;
    const second = t.options[1]?.votes ?? 0;
    outcomes.push({
      q,
      stat: {
        questionId: q.id,
        forDate: q.forDate.toISOString().slice(0, 10),
        type: q.type,
        renderedText: q.renderedText,
        totalVotes: t.totalVotes,
        topPct: first.percent,
        marginPct: Math.round(((first.votes - second) / t.totalVotes) * 100),
        winners: winnersOf(q, t.winnerKeys),
      },
    });
  }

  // Ties → more votes → earlier date → id.
  const tieBreak = (a: (typeof outcomes)[number], b: (typeof outcomes)[number]) =>
    b.stat.totalVotes - a.stat.totalVotes || a.q.forDate.getTime() - b.q.forDate.getTime() || (a.q.id < b.q.id ? -1 : 1);
  const closest = [...outcomes].sort((a, b) => a.stat.marginPct - b.stat.marginPct || tieBreak(a, b))[0] ?? null;
  const oneSided = [...outcomes].sort((a, b) => b.stat.marginPct - a.stat.marginPct || tieBreak(a, b))[0] ?? null;
  // One eligible question can't be both: it is "one-sided" from a 50-point margin, otherwise "closest".
  const same = !!closest && closest.q.id === oneSided?.q.id;
  const lopsided = same && closest.stat.marginPct >= 50;

  let busiestMonth: YearRecapData['busiestMonth'] = null;
  for (const [month, votes] of months) {
    if (!busiestMonth || votes > busiestMonth.votes || (votes === busiestMonth.votes && month < busiestMonth.month)) {
      busiestMonth = { month, votes };
    }
  }

  const photo = new Map<string, number>();
  for (const userId of input.photoWinnerIds) bump(photo, userId);

  return {
    version: YEAR_RECAP_VERSION,
    year: input.year,
    questions: answered.length,
    totalVotes: answered.reduce((s, q) => s + q.answers.length, 0),
    messages: input.messages,
    mostPicked: top(picked),
    mostActive: top(active),
    longestStreak: longestDailyRun(input.questions),
    busiestMonth,
    closestQuestion: closest && !lopsided ? closest.stat : null,
    mostOneSided: oneSided && (!same || lopsided) ? oneSided.stat : null,
    bestPair: bestPair(answered),
    photoWins: [...photo]
      .map(([userId, count]) => ({ userId, count }))
      .sort((a, b) => b.count - a.count || (a.userId < b.userId ? -1 : 1)),
  };
}

/** A calendar year as group-local dates: 1 Jan .. 31 Dec (both INCLUSIVE). */
export function yearPeriod(year: number): { start: Date; end: Date } {
  return { start: new Date(Date.UTC(year, 0, 1)), end: new Date(Date.UTC(year, 11, 31)) };
}

/**
 * Which year's recap is due for a group whose local date is `today` (UTC midnight)? 1 January once the recap hour
 * passed, and 2–7 January as catch-up → the previous year; otherwise null.
 */
export function dueYear(today: Date, hourPassed: boolean): number | null {
  if (today.getUTCMonth() !== 0) return null;
  const day = today.getUTCDate();
  if (day > YEAR_RECAP_CATCH_UP_DAYS) return null;
  if (day === 1 && !hourPassed) return null;
  return today.getUTCFullYear() - 1;
}
