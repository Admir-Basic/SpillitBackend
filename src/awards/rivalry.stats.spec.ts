import type { StoredOption } from '../questions/render.js';
import {
  agreesMostWith,
  choicesMatch,
  computeRivalries,
  fanCounts,
  pairAgreements,
  type RivalryQuestionInput,
} from './rivalry.stats.js';

const people: StoredOption[] = ['ana', 'sara', 'mirza', 'dino'].map((id) => ({ key: id, kind: 'member', userId: id, nickname: id }));
const yesNo: StoredOption[] = [
  { key: 'yes', kind: 'option', emoji: null, label: { en: 'Yes' } },
  { key: 'no', kind: 'option', emoji: null, label: { en: 'No' } },
];

/** `votes`: voter → choice (one key, or several for multi-pick). */
function question(
  options: StoredOption[],
  votes: Record<string, string | string[]>,
  extra: Partial<RivalryQuestionInput> = {},
): RivalryQuestionInput {
  return {
    type: options === yesNo ? 'YES_NO' : 'PICK_ONE',
    isAnonymous: false,
    status: 'CLOSED',
    options,
    answers: Object.entries(votes).map(([userId, choice]) => ({ userId, choice: Array.isArray(choice) ? choice : [choice] })),
    ...extra,
  };
}
const times = (n: number, q: RivalryQuestionInput) => Array.from({ length: n }, () => q);
const byKey = (questions: RivalryQuestionInput[]) => Object.fromEntries(computeRivalries(questions).map((p) => [p.key, p]));

describe('choicesMatch', () => {
  it('single-choice types: the same option or the same picked member', () => {
    for (const type of ['PICK_ONE', 'YES_NO', 'OPTIONS', 'WOULD_YOU_RATHER', 'DUEL_1V1', 'TEAM_2V2', 'PREDICT', 'ROLE', 'CUSTOM']) {
      expect(choicesMatch(type, ['a'], ['a'])).toBe(true);
      expect(choicesMatch(type, ['a'], ['b'])).toBe(false);
    }
  });

  it('PICK_MANY: overlap of at least half (intersection / union)', () => {
    expect(choicesMatch('PICK_MANY', ['a', 'b'], ['b', 'a'])).toBe(true);
    expect(choicesMatch('PICK_MANY', ['a', 'b'], ['a'])).toBe(true); // 1 / 2
    expect(choicesMatch('PICK_MANY', ['a', 'b'], ['a', 'c'])).toBe(false); // 1 / 3
    expect(choicesMatch('PICK_MANY', ['a'], ['b'])).toBe(false);
    expect(choicesMatch('PICK_MANY', ['a', 'a'], ['a'])).toBe(true); // duplicates don't count twice
  });

  it('skips types that cannot be compared, unknown types and empty choices', () => {
    expect(choicesMatch('TEAMS', ['ana=a'], ['ana=a'])).toBeNull();
    expect(choicesMatch('WRITE', ['x'], ['x'])).toBeNull();
    expect(choicesMatch('SOMETHING_NEW', ['x'], ['x'])).toBeNull();
    expect(choicesMatch('PICK_ONE', [], ['a'])).toBeNull();
  });
});

describe('pairAgreements', () => {
  it('counts shared questions and matches per pair, ids ordered', () => {
    const pairs = pairAgreements([
      question(yesNo, { sara: 'yes', ana: 'yes', mirza: 'no' }),
      question(yesNo, { sara: 'yes', ana: 'no' }),
      question(people, { ana: 'dino', sara: 'dino' }),
    ]);
    expect(pairs).toHaveLength(3);
    expect(pairs.find((p) => p.a === 'ana' && p.b === 'sara')).toEqual({ a: 'ana', b: 'sara', shared: 3, matches: 2, percent: 67 });
    expect(pairs.find((p) => p.a === 'mirza' && p.b === 'sara')).toEqual({ a: 'mirza', b: 'sara', shared: 1, matches: 0, percent: 0 });
  });

  it('NEVER counts anonymous questions, nor ones that are not closed', () => {
    const agree = { ana: 'yes', sara: 'yes' };
    expect(pairAgreements(times(5, question(yesNo, agree, { isAnonymous: true })))).toEqual([]);
    expect(pairAgreements(times(5, question(yesNo, agree, { status: 'OPEN' })))).toEqual([]);
    expect(fanCounts(times(5, question(people, { ana: 'sara' }, { isAnonymous: true })))).toEqual([]);
    expect(computeRivalries(times(5, question(people, { ana: 'sara', mirza: 'sara' }, { isAnonymous: true })))).toEqual([]);
    expect(agreesMostWith(times(5, question(yesNo, agree, { isAnonymous: true })), 'ana')).toEqual([]);

    // Mixed: only the public, closed ones are in the numbers.
    const mixed = [...times(3, question(yesNo, agree)), ...times(4, question(yesNo, agree, { isAnonymous: true }))];
    expect(pairAgreements(mixed)).toEqual([{ a: 'ana', b: 'sara', shared: 3, matches: 3, percent: 100 }]);
  });

  it('skips TEAMS, WRITE and unknown types, and answers without a usable choice', () => {
    const votes = { ana: 'x', sara: 'x' };
    const skipped = ['TEAMS', 'WRITE', 'FUTURE_TYPE'].map((type) => question(yesNo, votes, { type }));
    expect(pairAgreements(skipped)).toEqual([]);
    // A written answer arrives as an empty choice (Answer.choice = { text } is not an array).
    expect(pairAgreements([{ ...question(yesNo, {}), answers: [{ userId: 'ana', choice: [] }, { userId: 'sara', choice: [] }] }])).toEqual([]);
  });
});

describe('computeRivalries', () => {
  it('duo, fan and rivals from one week', () => {
    const res = byKey([
      question(people, { ana: 'sara', mirza: 'sara', sara: 'mirza' }),
      question(people, { ana: 'sara', mirza: 'sara', sara: 'ana' }),
      question(people, { ana: 'sara', mirza: 'dino', sara: 'mirza' }),
      question(yesNo, { ana: 'yes', mirza: 'yes', sara: 'no' }),
    ]);
    expect(res.duo).toEqual({ key: 'duo', a: 'ana', b: 'mirza', shared: 4, matches: 3, percent: 75 });
    // Ana voted for Sara on all 3 member questions; Mirza only twice.
    expect(res.fan).toEqual({ key: 'fan', a: 'ana', b: 'sara', shared: 3, matches: 3, percent: 100 });
    // Ana–Sara and Mirza–Sara both never agreed → ids decide.
    expect(res.rivals).toEqual({ key: 'rivals', a: 'ana', b: 'sara', shared: 4, matches: 0, percent: 0 });
    expect(computeRivalries([]).length).toBe(0);
  });

  it('needs 3 shared questions for a pair', () => {
    const two = times(2, question(yesNo, { ana: 'yes', sara: 'yes', mirza: 'no' }));
    expect(computeRivalries(two)).toEqual([]);
    const three = byKey(times(3, question(yesNo, { ana: 'yes', sara: 'yes', mirza: 'no' })));
    expect(three.duo).toMatchObject({ a: 'ana', b: 'sara', shared: 3, matches: 3 });
    expect(three.rivals).toMatchObject({ a: 'ana', b: 'mirza', shared: 3, matches: 0 });
  });

  it('duo needs at least 50 % agreement; rivals at most 34 %', () => {
    const agree = question(yesNo, { ana: 'yes', sara: 'yes' });
    const differ = question(yesNo, { ana: 'yes', sara: 'no' });
    // 2 of 5 = 40 %: neither a duo nor rivals.
    expect(computeRivalries([...times(2, agree), ...times(3, differ)])).toEqual([]);
    // 1 of 3 = 33 %: rivals.
    expect(byKey([agree, ...times(2, differ)])).toEqual({ rivals: { key: 'rivals', a: 'ana', b: 'sara', shared: 3, matches: 1, percent: 33 } });
    // 2 of 4 = 50 %: a duo, not rivals.
    expect(Object.keys(byKey([...times(2, agree), ...times(2, differ)]))).toEqual(['duo']);
  });

  it('ties on the rate → the pair with more shared questions, then ids', () => {
    const res = byKey([
      ...times(3, question(yesNo, { ana: 'yes', sara: 'yes', mirza: 'no', dino: 'no' })),
      question(yesNo, { mirza: 'yes', dino: 'yes' }),
    ]);
    // ana–sara 3/3, dino–mirza 4/4 → more shared wins.
    expect(res.duo).toMatchObject({ a: 'dino', b: 'mirza', shared: 4, matches: 4, percent: 100 });
    // Four pairs at 0/3 → smallest ids.
    expect(res.rivals).toMatchObject({ a: 'ana', b: 'dino', shared: 3, matches: 0 });

    const equal = byKey(times(3, question(yesNo, { ana: 'yes', sara: 'yes', mirza: 'no', dino: 'no' })));
    expect(equal.duo).toMatchObject({ a: 'ana', b: 'sara' });
  });

  it('fan: needs 3 votes for the same person, member options only, self-votes excluded', () => {
    expect(byKey(times(2, question(people, { ana: 'sara' }))).fan).toBeUndefined();
    expect(byKey(times(3, question(people, { ana: 'ana' }))).fan).toBeUndefined();
    // Option keys of an opinion question are not members, even when they look like one.
    const fake: StoredOption[] = [{ key: 'sara', kind: 'option', emoji: null, label: { en: 'Sara' } }];
    expect(byKey(times(3, question(fake, { ana: 'sara' }, { type: 'OPTIONS' }))).fan).toBeUndefined();
    expect(byKey(times(3, question(people, { ana: 'sara' }, { type: 'TEAMS' }))).fan).toBeUndefined();

    // PICK_MANY: every picked member gets a vote.
    const many = byKey(times(3, question(people, { ana: ['sara', 'ana'] }, { type: 'PICK_MANY' })));
    expect(many.fan).toEqual({ key: 'fan', a: 'ana', b: 'sara', shared: 3, matches: 3, percent: 100 });
  });

  it('fan ties: more votes first, then the higher rate, then ids', () => {
    const more = byKey([...times(4, question(people, { mirza: 'dino' })), ...times(3, question(people, { ana: 'sara' }))]);
    expect(more.fan).toMatchObject({ a: 'mirza', b: 'dino', matches: 4 });

    // Both 3 votes; Mirza answered one more member question without picking Dino → Ana's rate is higher.
    const rate = byKey([...times(3, question(people, { mirza: 'dino', ana: 'sara' })), question(people, { mirza: 'ana' })]);
    expect(rate.fan).toMatchObject({ a: 'ana', b: 'sara', shared: 3, matches: 3 });

    const ids = byKey(times(3, question(people, { mirza: 'dino', ana: 'sara' })));
    expect(ids.fan).toMatchObject({ a: 'ana', b: 'sara' });
  });
});

describe('agreesMostWith', () => {
  const questions = [
    ...times(3, question(yesNo, { ana: 'yes', sara: 'yes', mirza: 'yes', dino: 'no' })),
    question(yesNo, { ana: 'yes', sara: 'no', mirza: 'yes', dino: 'yes' }),
    question(yesNo, { ana: 'yes', zoe: 'yes' }),
  ];

  it('top partners by rate, then by shared questions; below 3 shared or without a match → not listed', () => {
    expect(agreesMostWith(questions, 'ana')).toEqual([
      { userId: 'mirza', shared: 4, matches: 4, percent: 100 },
      { userId: 'sara', shared: 4, matches: 3, percent: 75 },
      { userId: 'dino', shared: 4, matches: 1, percent: 25 },
    ]);
    expect(agreesMostWith(questions, 'dino').map((p) => p.userId)).toEqual(['ana', 'mirza']);
    expect(agreesMostWith(questions, 'zoe')).toEqual([]);
  });

  it('at most 3, only allowed (current) members', () => {
    const many = times(3, question(yesNo, { ana: 'yes', b: 'yes', c: 'yes', d: 'yes', e: 'yes' }));
    expect(agreesMostWith(many, 'ana').map((p) => p.userId)).toEqual(['b', 'c', 'd']);
    expect(agreesMostWith(many, 'ana', new Set(['c', 'e'])).map((p) => p.userId)).toEqual(['c', 'e']);
  });
});
