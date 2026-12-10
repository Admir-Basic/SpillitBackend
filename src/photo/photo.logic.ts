import type { QuestionDays } from '../common/time.js';

/**
 * Pure rules of the photo challenge (PLAN §3.13): which local day it arrives on, which prompt a group gets and who wins.
 * No I/O — covered by photo.logic.spec.ts.
 */

/** A closed challenge stays the "current" card on the group screen for this long. */
export const PHOTO_CURRENT_DAYS = 3;
/** Closed challenges listed under the current one. */
export const PHOTO_RECENT_LIMIT = 8;
/** Upload limit (the stored photo is resized by StorageService.uploadChallengePhoto). */
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;

/** ISO weekday (1 = Mon … 7 = Sun) of a group-local calendar date (UTC-midnight Date). */
export function isoWeekday(date: Date): number {
  return date.getUTCDay() || 7;
}

/**
 * The ISO weekday a group gets its photo challenge on: `limits.photoChallengeWeekday`, moved to Friday for
 * `WEEKDAYS` groups when the configured day is on the weekend (they get no dispatch on Sat/Sun). An invalid value
 * falls back to Saturday.
 */
export function photoWeekday(configured: number, days: QuestionDays): number {
  const day = Number.isInteger(configured) && configured >= 1 && configured <= 7 ? configured : 6;
  return days === 'WEEKDAYS' && day > 5 ? 5 : day;
}

export function isPhotoChallengeDay(forDate: Date, days: QuestionDays, configured: number): boolean {
  return isoWeekday(forDate) === photoWeekday(configured, days);
}

/**
 * A random prompt the group has not had yet; once all were used, the one used longest ago (ties → random).
 * `history` = the group's earlier challenges.
 */
export function pickPrompt<T extends { key: string }>(
  prompts: readonly T[],
  history: readonly { promptKey: string; forDate: Date }[],
  random: () => number = Math.random,
): T | null {
  if (prompts.length === 0) return null;
  const lastUsed = new Map<string, number>();
  for (const h of history) {
    lastUsed.set(h.promptKey, Math.max(lastUsed.get(h.promptKey) ?? 0, h.forDate.getTime()));
  }
  const pick = (list: readonly T[]) => list[Math.min(list.length - 1, Math.floor(random() * list.length))]!;
  const unused = prompts.filter((p) => !lastUsed.has(p.key));
  if (unused.length > 0) return pick(unused);
  const oldest = Math.min(...prompts.map((p) => lastUsed.get(p.key)!));
  return pick(prompts.filter((p) => lastUsed.get(p.key) === oldest));
}

export interface WinnerCandidate {
  id: string;
  votes: number;
  createdAt: Date;
}

/** Order of the photos once the challenge is closed: most votes first, ties → the earlier photo. */
export function byVotes(a: WinnerCandidate, b: WinnerCandidate): number {
  return b.votes - a.votes || a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
}

/**
 * Winner at close: most votes, ties → the earlier photo. Needs at least 2 photos (removed ones are not passed in)
 * and at least 1 vote — otherwise nobody wins.
 */
export function pickWinner<T extends WinnerCandidate>(submissions: readonly T[]): T | null {
  if (submissions.length < 2) return null;
  const best = [...submissions].sort(byVotes)[0]!;
  return best.votes >= 1 ? best : null;
}
