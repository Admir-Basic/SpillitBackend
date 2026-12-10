import { isPhotoChallengeDay, isoWeekday, photoWeekday, pickPrompt, pickWinner } from './photo.logic.js';

const day = (s: string) => new Date(`${s}T00:00:00.000Z`);

describe('photo challenge weekday', () => {
  // 2026-12-07 is a Monday.
  it('isoWeekday: Monday = 1 … Sunday = 7', () => {
    expect(isoWeekday(day('2026-12-07'))).toBe(1);
    expect(isoWeekday(day('2026-12-11'))).toBe(5);
    expect(isoWeekday(day('2026-12-12'))).toBe(6);
    expect(isoWeekday(day('2026-12-13'))).toBe(7);
  });

  it('EVERY_DAY groups get it on the configured day', () => {
    expect(photoWeekday(6, 'EVERY_DAY')).toBe(6);
    expect(photoWeekday(7, 'EVERY_DAY')).toBe(7);
    expect(photoWeekday(3, 'EVERY_DAY')).toBe(3);
    expect(isPhotoChallengeDay(day('2026-12-12'), 'EVERY_DAY', 6)).toBe(true);
    expect(isPhotoChallengeDay(day('2026-12-11'), 'EVERY_DAY', 6)).toBe(false);
    expect(isPhotoChallengeDay(day('2026-12-13'), 'EVERY_DAY', 6)).toBe(false);
  });

  it('WEEKDAYS groups get a weekend challenge on Friday', () => {
    expect(photoWeekday(6, 'WEEKDAYS')).toBe(5);
    expect(photoWeekday(7, 'WEEKDAYS')).toBe(5);
    expect(photoWeekday(2, 'WEEKDAYS')).toBe(2);
    expect(isPhotoChallengeDay(day('2026-12-11'), 'WEEKDAYS', 6)).toBe(true);
    expect(isPhotoChallengeDay(day('2026-12-12'), 'WEEKDAYS', 6)).toBe(false);
    expect(isPhotoChallengeDay(day('2026-12-09'), 'WEEKDAYS', 3)).toBe(true);
  });

  it('an invalid configured day falls back to Saturday', () => {
    expect(photoWeekday(0, 'EVERY_DAY')).toBe(6);
    expect(photoWeekday(8, 'EVERY_DAY')).toBe(6);
    expect(photoWeekday(2.5, 'EVERY_DAY')).toBe(6);
    expect(photoWeekday(0, 'WEEKDAYS')).toBe(5);
  });
});

describe('pickPrompt', () => {
  const prompts = [{ key: 'desk' }, { key: 'view' }, { key: 'lunch' }];

  it('returns null without prompts', () => {
    expect(pickPrompt([], [])).toBeNull();
  });

  it('prefers prompts the group has not had', () => {
    const history = [
      { promptKey: 'desk', forDate: day('2026-11-28') },
      { promptKey: 'lunch', forDate: day('2026-12-05') },
    ];
    for (const r of [0, 0.5, 0.999]) expect(pickPrompt(prompts, history, () => r)?.key).toBe('view');
  });

  it('picks randomly among unused prompts', () => {
    expect(pickPrompt(prompts, [], () => 0)?.key).toBe('desk');
    expect(pickPrompt(prompts, [], () => 0.5)?.key).toBe('view');
    expect(pickPrompt(prompts, [], () => 0.999)?.key).toBe('lunch');
    // A random source that returns 1 must not run past the end.
    expect(pickPrompt(prompts, [], () => 1)?.key).toBe('lunch');
  });

  it('when all were used, takes the least recently used (by its latest use)', () => {
    const history = [
      { promptKey: 'desk', forDate: day('2026-10-03') },
      { promptKey: 'view', forDate: day('2026-10-10') },
      { promptKey: 'lunch', forDate: day('2026-10-17') },
      // "desk" came around again, so "view" is now the oldest.
      { promptKey: 'desk', forDate: day('2026-10-24') },
    ];
    expect(pickPrompt(prompts, history, () => 0.7)?.key).toBe('view');
  });

  it('ignores history of prompts that are no longer active', () => {
    const history = [{ promptKey: 'retired', forDate: day('2026-10-03') }];
    expect(pickPrompt([{ key: 'desk' }], history)?.key).toBe('desk');
  });
});

describe('pickWinner', () => {
  const sub = (id: string, votes: number, at: string) => ({ id, votes, createdAt: new Date(at) });

  it('most votes wins', () => {
    const w = pickWinner([sub('a', 1, '2026-12-12T10:00:00Z'), sub('b', 3, '2026-12-12T11:00:00Z'), sub('c', 2, '2026-12-12T09:00:00Z')]);
    expect(w?.id).toBe('b');
  });

  it('a tie goes to the earlier photo', () => {
    const w = pickWinner([sub('a', 2, '2026-12-12T12:00:00Z'), sub('b', 2, '2026-12-12T11:00:00Z'), sub('c', 0, '2026-12-12T09:00:00Z')]);
    expect(w?.id).toBe('b');
  });

  it('needs at least two photos', () => {
    expect(pickWinner([])).toBeNull();
    expect(pickWinner([sub('a', 1, '2026-12-12T10:00:00Z')])).toBeNull();
  });

  it('needs at least one vote', () => {
    expect(pickWinner([sub('a', 0, '2026-12-12T10:00:00Z'), sub('b', 0, '2026-12-12T11:00:00Z')])).toBeNull();
  });

  it('does not reorder the input', () => {
    const list = [sub('a', 0, '2026-12-12T10:00:00Z'), sub('b', 5, '2026-12-12T11:00:00Z')];
    pickWinner(list);
    expect(list.map((s) => s.id)).toEqual(['a', 'b']);
  });
});
