import {
  bestPair,
  computeYearRecap,
  dueYear,
  longestDailyRun,
  yearPeriod,
  type YearQuestionInput,
} from './year-recap.stats.js';

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const member = (id: string) => ({ key: id, kind: 'member' as const, userId: id, nickname: id });
const yesNo = [
  { key: 'yes', kind: 'option' as const, emoji: null, label: { en: 'Yes', bs: 'Da' } },
  { key: 'no', kind: 'option' as const, emoji: null, label: { en: 'No', bs: 'Ne' } },
];
const votes = (map: Record<string, string>) => Object.entries(map).map(([userId, key]) => ({ userId, choice: [key] }));

function q(id: string, over: Partial<YearQuestionInput>): YearQuestionInput {
  return {
    id,
    forDate: d('2026-03-01'),
    type: 'PICK_ONE',
    isAnonymous: false,
    isDaily: false,
    options: ['a', 'b', 'c'].map(member),
    renderedText: { en: id, bs: id },
    answers: [],
    ...over,
  };
}

describe('computeYearRecap', () => {
  it('needs the minimum number of closed questions and at least one vote', () => {
    const one = [q('q1', { answers: votes({ a: 'b' }) })];
    expect(computeYearRecap({ year: 2026, questions: one, messages: 0, photoWinnerIds: [] })).toBeNull();
    expect(computeYearRecap({ year: 2026, questions: one, messages: 0, photoWinnerIds: [] }, { minClosedQuestions: 1 })).not.toBeNull();
    expect(
      computeYearRecap({ year: 2026, questions: [q('q1', {})], messages: 0, photoWinnerIds: [] }, { minClosedQuestions: 1 }),
    ).toBeNull();
  });

  it('aggregates the year; anonymous and WRITE questions only count as questions and votes', () => {
    const questions = [
      // March: b is picked twice, unanimous-ish (margin 33)
      q('m1', { answers: votes({ a: 'b', b: 'c', c: 'b' }) }),
      // May: 3–0 → the most one-sided
      q('m2', { forDate: d('2026-05-02'), type: 'YES_NO', options: yesNo, answers: votes({ a: 'yes', b: 'yes', c: 'yes' }) }),
      // May: 2–2 → the closest
      q('m3', { forDate: d('2026-05-03'), type: 'YES_NO', options: yesNo, answers: votes({ a: 'yes', b: 'no', c: 'yes', d: 'no' }) }),
      // Anonymous: everyone picks "a" → never "most picked", never an outcome, never a pair
      q('anon', { forDate: d('2026-05-04'), isAnonymous: true, answers: votes({ a: 'a', b: 'a', c: 'a' }) }),
      // WRITE: no option keys
      q('w1', { forDate: d('2026-05-05'), type: 'WRITE', options: [], answers: [{ userId: 'a', choice: [] }, { userId: 'b', choice: [] }] }),
      // Closed without votes
      q('empty', { forDate: d('2026-06-01') }),
    ];
    const r = computeYearRecap(
      { year: 2026, questions, messages: 42, photoWinnerIds: ['c', 'a', 'c'] },
      { minClosedQuestions: 1 },
    )!;
    expect(r).toMatchObject({
      year: 2026,
      questions: 5,
      totalVotes: 15,
      messages: 42,
      mostPicked: { userId: 'b', count: 2 },
      mostActive: { userId: 'a', count: 5 },
      busiestMonth: { month: 5, votes: 12 },
      photoWins: [
        { userId: 'c', count: 2 },
        { userId: 'a', count: 1 },
      ],
    });
    expect(r.closestQuestion).toMatchObject({ questionId: 'm3', totalVotes: 4, topPct: 50, marginPct: 0 });
    expect(r.closestQuestion!.winners).toHaveLength(2);
    expect(r.mostOneSided).toMatchObject({ questionId: 'm2', topPct: 100, marginPct: 100, forDate: '2026-05-02' });
    expect(r.mostOneSided!.winners).toEqual([{ kind: 'option', label: { en: 'Yes', bs: 'Da' }, emoji: null }]);
    // Only ids and numbers besides the question text.
    expect(JSON.stringify(r)).not.toContain('nickname');
  });

  it('a single eligible question is either the closest or the most one-sided, never both', () => {
    const close = computeYearRecap(
      { year: 2026, questions: [q('q1', { answers: votes({ a: 'b', b: 'c', c: 'b' }) })], messages: 0, photoWinnerIds: [] },
      { minClosedQuestions: 1 },
    )!;
    expect(close.closestQuestion?.questionId).toBe('q1');
    expect(close.mostOneSided).toBeNull();
    const clear = computeYearRecap(
      { year: 2026, questions: [q('q1', { answers: votes({ a: 'b', b: 'b', c: 'b' }) })], messages: 0, photoWinnerIds: [] },
      { minClosedQuestions: 1 },
    )!;
    expect(clear.closestQuestion).toBeNull();
    expect(clear.mostOneSided?.questionId).toBe('q1');
  });

  it('questions with fewer than 3 votes have no outcome', () => {
    const r = computeYearRecap(
      { year: 2026, questions: [q('q1', { answers: votes({ a: 'b', b: 'b' }) })], messages: 0, photoWinnerIds: [] },
      { minClosedQuestions: 1 },
    )!;
    expect(r.closestQuestion).toBeNull();
    expect(r.mostOneSided).toBeNull();
  });
});

describe('bestPair', () => {
  const same = (id: string, over: Partial<YearQuestionInput> = {}) => q(id, { answers: votes({ a: 'c', b: 'c', c: 'a' }), ...over });

  it('needs 3 shared questions', () => {
    expect(bestPair([same('1'), same('2')])).toBeNull();
    expect(bestPair([same('1'), same('2'), same('3')])).toEqual({ userIds: ['a', 'b'], matches: 3, shared: 3 });
  });

  it('never counts anonymous, WRITE or TEAMS questions', () => {
    const qs = [same('1'), same('2'), same('3', { isAnonymous: true }), same('4', { type: 'WRITE' }), same('5', { type: 'TEAMS' })];
    expect(bestPair(qs)).toBeNull();
  });

  it('most matches wins; ties go to the higher match rate', () => {
    const qs = [
      q('1', { answers: votes({ a: 'c', b: 'c', c: 'a', d: 'a' }) }),
      q('2', { answers: votes({ a: 'c', b: 'c', c: 'b', d: 'b' }) }),
      q('3', { answers: votes({ a: 'b', b: 'a', c: 'a', d: 'a' }) }),
      // a+b answered a 4th question and disagreed → 2/4, c+d stay 3/3
      q('4', { answers: votes({ a: 'b', b: 'c' }) }),
    ];
    expect(bestPair(qs)).toEqual({ userIds: ['c', 'd'], matches: 3, shared: 3 });
  });

  it('multi-select picks match only when the sets are equal', () => {
    const multi = (id: string, a: string[], b: string[]) =>
      q(id, { type: 'PICK_MANY', answers: [{ userId: 'a', choice: a }, { userId: 'b', choice: b }] });
    expect(bestPair([multi('1', ['a', 'b'], ['b', 'a']), multi('2', ['a'], ['a', 'b']), multi('3', ['c'], ['c'])])).toEqual({
      userIds: ['a', 'b'],
      matches: 2,
      shared: 3,
    });
  });
});

describe('longestDailyRun', () => {
  it('counts consecutive questions of the day; a missed one resets, other slots are ignored', () => {
    const day = (n: number, voters: string[], isDaily = true) =>
      q(`d${n}`, { forDate: d(`2026-01-0${n}`), isDaily, answers: voters.map((userId) => ({ userId, choice: ['a'] })) });
    const qs = [day(1, ['a', 'b']), day(2, ['a', 'b']), day(3, ['b']), day(4, ['a', 'b']), day(5, ['a']), day(6, ['a', 'c'], false)];
    expect(longestDailyRun(qs)).toEqual({ userId: 'b', days: 4 });
    expect(longestDailyRun([day(1, ['a'])])).toBeNull();
  });
});

describe('year period and schedule', () => {
  it('1 Jan .. 31 Dec', () => {
    expect(yearPeriod(2026)).toEqual({ start: d('2026-01-01'), end: d('2026-12-31') });
  });

  it('is due on 1 January after the hour, with a catch-up until 7 January', () => {
    expect(dueYear(d('2026-12-31'), true)).toBeNull();
    expect(dueYear(d('2027-01-01'), false)).toBeNull();
    expect(dueYear(d('2027-01-01'), true)).toBe(2026);
    expect(dueYear(d('2027-01-07'), false)).toBe(2026);
    expect(dueYear(d('2027-01-08'), true)).toBeNull();
    expect(dueYear(d('2027-06-01'), true)).toBeNull();
  });
});
