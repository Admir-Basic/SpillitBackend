/**
 * Time-zone helpers. The DB stores UTC; a group's "day" (forDate) and dailyTime live in Group.timezone.
 * A forDate is represented as a JS Date at UTC midnight (what Prisma expects for @db.Date).
 */

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function localParts(timeZone: string, at: Date): LocalParts {
  const parts: Record<string, number> = {};
  for (const p of formatter(timeZone).formatToParts(at)) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  return {
    year: parts.year!,
    month: parts.month!,
    day: parts.day!,
    hour: parts.hour!,
    minute: parts.minute!,
    second: parts.second!,
  };
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    formatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** "HH:mm", 00:00–23:59. */
export const DAILY_TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Group-local calendar date as a UTC-midnight Date. */
export function localDate(timeZone: string, at: Date = new Date()): Date {
  const p = localParts(timeZone, at);
  return new Date(Date.UTC(p.year, p.month - 1, p.day));
}

/** "YYYY-MM-DD" of a UTC-midnight date. */
export function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Parses "YYYY-MM-DD" into a UTC-midnight Date. */
export function parseDate(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000);
}

/** Offset of `timeZone` from UTC at instant `at`, in ms (local = utc + offset). */
function offsetMs(timeZone: string, at: Date): number {
  const p = localParts(timeZone, at);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** UTC instant of wall-clock `time` ("HH:mm") on local calendar `date` in `timeZone`. */
export function zonedToUtc(date: Date, time: string, timeZone: string): Date {
  const [h, m] = time.split(':').map(Number);
  const wall = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), h, m);
  // Two passes handle DST transitions (the offset at the guess may differ from the offset at the result).
  let utc = wall - offsetMs(timeZone, new Date(wall));
  utc = wall - offsetMs(timeZone, new Date(utc));
  return new Date(utc);
}

/** On which local days a group gets new questions (mirrors the Prisma enum). */
export type QuestionDays = 'EVERY_DAY' | 'WEEKDAYS';

/** Is the local calendar `date` (UTC midnight) a day on which new questions arrive? WEEKDAYS = Mon–Fri. */
export function isQuestionDay(date: Date, days: QuestionDays): boolean {
  if (days === 'EVERY_DAY') return true;
  const dow = date.getUTCDay();
  return dow !== 0 && dow !== 6;
}

/** The first question day strictly after `date` (Friday → Monday for WEEKDAYS). */
export function nextQuestionDate(date: Date, days: QuestionDays): Date {
  let next = addDays(date, 1);
  while (!isQuestionDay(next, days)) next = addDays(next, 1);
  return next;
}

/** Next instant (strictly after `now`) at which the group's daily slots are filled. */
export function nextDailyAt(
  timeZone: string,
  dailyTime: string,
  now: Date = new Date(),
  days: QuestionDays = 'EVERY_DAY',
): Date {
  const today = localDate(timeZone, now);
  const todayAt = zonedToUtc(today, dailyTime, timeZone);
  if (todayAt > now && isQuestionDay(today, days)) return todayAt;
  return zonedToUtc(nextQuestionDate(today, days), dailyTime, timeZone);
}

/** Has today's dailyTime already passed in the group's timezone? */
export function dailyTimePassed(timeZone: string, dailyTime: string, now: Date = new Date()): boolean {
  return zonedToUtc(localDate(timeZone, now), dailyTime, timeZone) <= now;
}
