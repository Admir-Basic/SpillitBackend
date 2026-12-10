import {
  formatDate,
  localDate,
  nextDailyAt,
  zonedToUtc,
  parseDate,
  dailyTimePassed,
  isQuestionDay,
  nextQuestionDate,
} from './time.js';

describe('time helpers', () => {
  it('computes the local calendar date in a timezone', () => {
    const at = new Date('2026-11-30T23:30:00Z'); // 00:30 next day in Sarajevo (UTC+1)
    expect(formatDate(localDate('Europe/Sarajevo', at))).toBe('2026-12-01');
    expect(formatDate(localDate('America/New_York', at))).toBe('2026-11-30');
  });

  it('converts wall-clock time to UTC (winter and summer)', () => {
    expect(zonedToUtc(parseDate('2026-11-30'), '21:00', 'Europe/Sarajevo').toISOString()).toBe(
      '2026-11-30T20:00:00.000Z',
    );
    expect(zonedToUtc(parseDate('2026-07-01'), '21:00', 'Europe/Sarajevo').toISOString()).toBe(
      '2026-07-01T19:00:00.000Z',
    );
  });

  it('handles the DST switch day', () => {
    // 2026-03-29: Europe switches to summer time at 02:00 local.
    expect(zonedToUtc(parseDate('2026-03-29'), '21:00', 'Europe/Sarajevo').toISOString()).toBe(
      '2026-03-29T19:00:00.000Z',
    );
  });

  it('returns the next dispatch instant', () => {
    const tz = 'Europe/Sarajevo';
    expect(nextDailyAt(tz, '21:00', new Date('2026-11-30T10:00:00Z')).toISOString()).toBe(
      '2026-11-30T20:00:00.000Z',
    );
    expect(nextDailyAt(tz, '21:00', new Date('2026-11-30T20:00:00Z')).toISOString()).toBe(
      '2026-12-01T20:00:00.000Z',
    );
    expect(dailyTimePassed(tz, '21:00', new Date('2026-11-30T20:00:00Z'))).toBe(true);
    expect(dailyTimePassed(tz, '21:00', new Date('2026-11-30T19:59:00Z'))).toBe(false);
  });

  it('skips weekends for WEEKDAYS groups', () => {
    const tz = 'Europe/Sarajevo';
    const fri = parseDate('2026-12-04');
    expect(isQuestionDay(fri, 'WEEKDAYS')).toBe(true);
    expect(isQuestionDay(parseDate('2026-12-05'), 'WEEKDAYS')).toBe(false);
    expect(isQuestionDay(parseDate('2026-12-06'), 'EVERY_DAY')).toBe(true);
    expect(formatDate(nextQuestionDate(fri, 'WEEKDAYS'))).toBe('2026-12-07');
    expect(formatDate(nextQuestionDate(fri, 'EVERY_DAY'))).toBe('2026-12-05');
    // Friday after 21:00 and all weekend → Monday 21:00.
    expect(nextDailyAt(tz, '21:00', new Date('2026-12-04T20:30:00Z'), 'WEEKDAYS').toISOString()).toBe('2026-12-07T20:00:00.000Z');
    expect(nextDailyAt(tz, '21:00', new Date('2026-12-05T10:00:00Z'), 'WEEKDAYS').toISOString()).toBe('2026-12-07T20:00:00.000Z');
    expect(nextDailyAt(tz, '21:00', new Date('2026-12-04T10:00:00Z'), 'WEEKDAYS').toISOString()).toBe('2026-12-04T20:00:00.000Z');
  });
});
