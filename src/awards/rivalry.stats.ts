import type { StoredOption } from '../questions/render.js';

/**
 * Rivals and duos (PLAN §3.19): who agrees with whom. Pure — unit-tested in rivalry.stats.spec.ts.
 *
 * HARD PRIVACY RULE: anonymous questions are never counted, not even in aggregate — an agreement rate over them would
 * leak how someone voted. Only CLOSED questions count (results of an open question belong to those who voted).
 * Both filters are applied here as well, whatever the caller passes in.
 */

/** A pair needs this many questions both answered. */
export const PAIR_MIN_SHARED = 3;
/** "Duo of the week" must agree at least this often (percent) — otherwise the "best" pair of a quarrelsome week is no duo. */
export const DUO_MIN_PERCENT = 50;
/** "Rivals" only when the agreement rate is clearly low (percent; 1 of 3 still counts). */
export const RIVALS_MAX_PERCENT = 34;
/** "Biggest fan": at least this many votes for the same person. */
export const FAN_MIN_VOTES = 3;
/** PICK_MANY answers match when intersection / union of the picks is at least this. */
export const MULTI_MATCH_MIN_OVERLAP = 0.5;
/** "Agrees most with" on the member card. */
export const AGREES_WITH_TOP = 3;

/** One option per voter: same key = match. */
const SINGLE_CHOICE_TYPES: ReadonlySet<string> = new Set([
  'PICK_ONE',
  'YES_NO',
  'OPTIONS',
  'WOULD_YOU_RATHER',
  'DUEL_1V1',
  'TEAM_2V2',
  'PREDICT',
  'ROLE',
  'CUSTOM',
]);
/** Several options per voter: match by overlap. */
const MULTI_CHOICE_TYPES: ReadonlySet<string> = new Set(['PICK_MANY']);
// Everything else is skipped: TEAMS (a whole line-up, not a pick), WRITE (free text) and any type added later.

export const RIVALRY_KEYS = ['duo', 'fan', 'rivals'] as const;
export type RivalryKey = (typeof RIVALRY_KEYS)[number];

export interface RivalryQuestionInput {
  /** `string`, not QuestionType: unknown / future types are skipped instead of breaking the build. */
  type: string;
  isAnonymous: boolean;
  /** Anything but 'CLOSED' is ignored. */
  status: string;
  options: StoredOption[];
  answers: { userId: string; choice: string[] }[];
}

export interface PairAgreement {
  /** `a < b` (user ids), so a pair has one representation. */
  a: string;
  b: string;
  /** Questions both answered. */
  shared: number;
  /** Shared questions where their choices matched. */
  matches: number;
  /** round(100 × matches / shared). */
  percent: number;
}

/**
 * Stored in WeeklyAward.data.pairs (ids only).
 * duo / rivals: `a` < `b`, `shared` = questions both answered, `matches` = questions they agreed on.
 * fan: `a` = the fan, `b` = who they vote for, `shared` = member questions `a` answered where `b` was an option,
 * `matches` = votes of `a` for `b`.
 */
export interface StoredPairAward {
  key: RivalryKey;
  a: string;
  b: string;
  shared: number;
  matches: number;
  percent: number;
}

const counted = (q: RivalryQuestionInput) => !q.isAnonymous && q.status === 'CLOSED';
const percentOf = (matches: number, shared: number) => (shared > 0 ? Math.round((matches / shared) * 100) : 0);

/** Null = the two answers can't be compared (type skipped, or an empty / malformed choice). */
export function choicesMatch(type: string, a: string[], b: string[]): boolean | null {
  if (a.length === 0 || b.length === 0) return null;
  if (SINGLE_CHOICE_TYPES.has(type)) return a[0] === b[0];
  if (MULTI_CHOICE_TYPES.has(type)) {
    const setA = new Set(a);
    const setB = new Set(b);
    let common = 0;
    for (const key of setA) if (setB.has(key)) common++;
    return common / (setA.size + setB.size - common) >= MULTI_MATCH_MIN_OVERLAP;
  }
  return null;
}

/** Agreement of every pair of voters over closed, non-anonymous, comparable questions. Unsorted. */
export function pairAgreements(questions: RivalryQuestionInput[]): PairAgreement[] {
  const pairs = new Map<string, { a: string; b: string; shared: number; matches: number }>();
  for (const q of questions) {
    if (!counted(q)) continue;
    // One answer per user (the DB guarantees it; a duplicate must not count twice).
    const answers = [...new Map(q.answers.map((x) => [x.userId, x])).values()];
    for (let i = 0; i < answers.length; i++) {
      for (let j = i + 1; j < answers.length; j++) {
        const x = answers[i]!;
        const y = answers[j]!;
        const match = choicesMatch(q.type, x.choice, y.choice);
        if (match === null) continue;
        const [a, b] = x.userId < y.userId ? [x.userId, y.userId] : [y.userId, x.userId];
        const key = `${a}|${b}`;
        const pair = pairs.get(key) ?? { a, b, shared: 0, matches: 0 };
        pair.shared++;
        if (match) pair.matches++;
        pairs.set(key, pair);
      }
    }
  }
  return [...pairs.values()].map((p) => ({ ...p, percent: percentOf(p.matches, p.shared) }));
}

/** Exact comparison of two rates (no rounding): > 0 when x agrees more often than y. */
const rateDiff = (x: { matches: number; shared: number }, y: { matches: number; shared: number }) =>
  x.matches * y.shared - y.matches * x.shared;
const byIds = (x: { a: string; b: string }, y: { a: string; b: string }) => x.a.localeCompare(y.a) || x.b.localeCompare(y.b);

/**
 * How often each member voted for each other member: member options of comparable questions only, self-votes excluded.
 * `shared` = questions where `a` answered and `b` was on offer (so `matches / shared` is "how often when they could").
 */
export function fanCounts(questions: RivalryQuestionInput[]): StoredPairAward[] {
  const fans = new Map<string, { a: string; b: string; shared: number; matches: number }>();
  for (const q of questions) {
    if (!counted(q)) continue;
    if (!SINGLE_CHOICE_TYPES.has(q.type) && !MULTI_CHOICE_TYPES.has(q.type)) continue;
    const memberByKey = new Map(q.options.flatMap((o) => (o.kind === 'member' ? [[o.key, o.userId] as const] : [])));
    if (memberByKey.size === 0) continue;
    const offered = new Set(memberByKey.values());
    const seen = new Set<string>();
    for (const answer of q.answers) {
      if (seen.has(answer.userId) || answer.choice.length === 0) continue;
      seen.add(answer.userId);
      const picked = new Set(answer.choice.flatMap((key) => memberByKey.get(key) ?? []));
      for (const target of offered) {
        if (target === answer.userId) continue;
        const key = `${answer.userId}|${target}`;
        const fan = fans.get(key) ?? { a: answer.userId, b: target, shared: 0, matches: 0 };
        fan.shared++;
        if (picked.has(target)) fan.matches++;
        fans.set(key, fan);
      }
    }
  }
  return [...fans.values()].map((f) => ({ key: 'fan' as const, ...f, percent: percentOf(f.matches, f.shared) }));
}

/**
 * The week's pair awards, in RIVALRY_KEYS order; each can be missing.
 * duo: highest agreement rate (≥ DUO_MIN_PERCENT), tie → more shared questions.
 * fan: most votes for one person (≥ FAN_MIN_VOTES), tie → higher rate.
 * rivals: lowest agreement rate (≤ RIVALS_MAX_PERCENT), tie → more shared questions.
 * Last tie-break is always the user ids, so the result is deterministic.
 */
export function computeRivalries(questions: RivalryQuestionInput[]): StoredPairAward[] {
  const pairs = pairAgreements(questions).filter((p) => p.shared >= PAIR_MIN_SHARED);
  const out: StoredPairAward[] = [];

  const duo = pairs
    .filter((p) => p.matches * 100 >= DUO_MIN_PERCENT * p.shared)
    .sort((x, y) => rateDiff(y, x) || y.shared - x.shared || byIds(x, y))[0];
  if (duo) out.push({ key: 'duo', ...duo });

  const fan = fanCounts(questions)
    .filter((f) => f.matches >= FAN_MIN_VOTES)
    .sort((x, y) => y.matches - x.matches || rateDiff(y, x) || byIds(x, y))[0];
  if (fan) out.push(fan);

  const rivals = pairs
    .filter((p) => p.matches * 100 <= RIVALS_MAX_PERCENT * p.shared)
    .sort((x, y) => rateDiff(x, y) || y.shared - x.shared || byIds(x, y))[0];
  if (rivals) out.push({ key: 'rivals', ...rivals });

  return out;
}

export interface AgreesWith {
  userId: string;
  shared: number;
  matches: number;
  percent: number;
}

/**
 * "Agrees most with" (member card): up to AGREES_WITH_TOP members `userId` agrees with most often — at least
 * PAIR_MIN_SHARED shared questions and one match; highest rate first, tie → more shared questions → user id.
 * `allowed` limits the partners (current members).
 */
export function agreesMostWith(questions: RivalryQuestionInput[], userId: string, allowed?: ReadonlySet<string>): AgreesWith[] {
  return pairAgreements(questions)
    .filter((p) => (p.a === userId || p.b === userId) && p.shared >= PAIR_MIN_SHARED && p.matches > 0)
    .map((p) => ({ userId: p.a === userId ? p.b : p.a, shared: p.shared, matches: p.matches, percent: p.percent }))
    .filter((p) => !allowed || allowed.has(p.userId))
    .sort((x, y) => rateDiff(y, x) || y.shared - x.shared || x.userId.localeCompare(y.userId))
    .slice(0, AGREES_WITH_TOP);
}
