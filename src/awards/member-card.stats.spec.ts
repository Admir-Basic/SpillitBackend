import type { StoredOption } from '../questions/render.js';
import {
  computeGroupStats,
  computeMemberCard,
  LOYAL_MIN_STREAK,
  ORACLE_MIN_PREDICTIONS,
  STAR_MIN_VOTES,
  titleHolders,
  type CardMemberInput,
  type CardQuestionInput,
  type MemberCardInput,
  type MemberStats,
} from './member-card.stats.js';

const ids = ['ana', 'sara', 'mirza'];
const people: StoredOption[] = ids.map((id) => ({ key: id, kind: 'member', userId: id, nickname: id }));
const yesNo: StoredOption[] = [
  { key: 'yes', kind: 'option', emoji: null, label: { en: 'Yes' } },
  { key: 'no', kind: 'option', emoji: null, label: { en: 'No' } },
];
const member = (userId: string, extra: Partial<CardMemberInput> = {}): CardMemberInput => ({
  userId,
  joinedAt: new Date('2026-11-01T00:00:00Z'),
  leftAt: null,
  streak: 0,
  bestStreak: 0,
  ...extra,
});

/** `votes`: [voter, choice, predictionCorrect?]. */
function question(
  id: string,
  day: string,
  options: StoredOption[],
  votes: [string, string, (boolean | null)?][],
  extra: Partial<CardQuestionInput> = {},
): CardQuestionInput {
  return {
    id,
    forDate: new Date(`${day}T00:00:00Z`),
    type: options === yesNo ? 'YES_NO' : 'PICK_ONE',
    isAnonymous: false,
    options,
    renderedText: { en: `Question ${id}` },
    answers: votes.map(([userId, choice, predictionCorrect]) => ({ userId, choice: [choice], predictionCorrect: predictionCorrect ?? null })),
    ...extra,
  };
}

const base = (questions: CardQuestionInput[], extra: Partial<MemberCardInput> = {}): MemberCardInput => ({
  questions,
  members: ids.map((id) => member(id)),
  messages: new Map(),
  weeklyAwards: new Map(),
  photoWins: new Map(),
  ...extra,
});

const stats = (s: Partial<MemberStats>): MemberStats => ({
  votesReceived: 0,
  wins: 0,
  answers: 0,
  predictionHits: 0,
  predictionTotal: 0,
  streak: 0,
  bestStreak: 0,
  weeklyAwards: 0,
  photoWins: 0,
  inSync: 0,
  messages: 0,
  ...s,
});

describe('computeMemberCard', () => {
  const questions = [
    question('q1', '2026-12-01', people, [
      ['ana', 'sara', true],
      ['sara', 'mirza', false],
      ['mirza', 'sara', true],
    ]),
    question('q2', '2026-12-02', people, [
      ['ana', 'sara', true],
      ['sara', 'ana', null],
      ['mirza', 'sara'],
    ]),
    // Everyone picks Sara: 100 % beats the two 67 % wins.
    question('q3', '2026-12-03', people, [
      ['ana', 'sara'],
      ['mirza', 'sara'],
    ]),
    question('q4', '2026-12-04', yesNo, [
      ['ana', 'yes'],
      ['sara', 'yes'],
      ['mirza', 'no'],
    ]),
    // Anonymous: must not change anything.
    question(
      'anon',
      '2026-12-05',
      people,
      [
        ['ana', 'mirza', true],
        ['sara', 'mirza', true],
        ['mirza', 'ana', true],
      ],
      { isAnonymous: true },
    ),
  ];
  const input = base(questions, {
    members: [member('ana', { streak: 2, bestStreak: 9 }), member('sara', { streak: 4, bestStreak: 3 }), member('mirza')],
    messages: new Map([['sara', 4]]),
    weeklyAwards: new Map([['sara', 3]]),
    photoWins: new Map([['mirza', 2]]),
  });

  it('numbers of one member', () => {
    const card = computeMemberCard(input, 'sara');
    expect(card.stats).toMatchObject({
      votesReceived: 6,
      wins: 3,
      answers: 3,
      predictionHits: 0,
      predictionTotal: 1,
      streak: 4,
      bestStreak: 4,
      weeklyAwards: 3,
      photoWins: 0,
    });
    expect(card.topWins.map((w) => [w.questionId, w.percent, w.votes])).toEqual([
      ['q3', 100, 2],
      ['q2', 67, 2],
      ['q1', 67, 2],
    ]);
    expect(card.topWins[0]).toMatchObject({ forDate: '2026-12-03', renderedText: { en: 'Question q3' } });
  });

  it('titles go to the single leader above the minimum', () => {
    expect(computeMemberCard(input, 'sara').titles).toEqual(['star', 'chatterbox', 'weeklyChamp']);
    // Ana: voted with the winner 4 times, best streak 9; only 2 scored predictions → no oracle.
    expect(computeMemberCard(input, 'ana').titles).toEqual(['loyal', 'inSync']);
    expect(computeMemberCard(input, 'mirza').titles).toEqual(['photographer']);
    expect(computeMemberCard(input, 'nobody')).toMatchObject({ stats: { answers: 0 }, topWins: [], titles: [] });
  });

  it('keeps at most 5 top wins', () => {
    const many = Array.from({ length: 7 }, (_, i) =>
      question(`w${i}`, `2026-12-0${i + 1}`, people, [
        ['ana', 'sara'],
        ['mirza', 'sara'],
      ]),
    );
    const card = computeMemberCard(base(many), 'sara');
    expect(card.stats.wins).toBe(7);
    // Same percent and votes → newest first.
    expect(card.topWins.map((w) => w.questionId)).toEqual(['w6', 'w5', 'w4', 'w3', 'w2']);
  });

  it('TEAMS questions count as answers only', () => {
    const teams = question('t', '2026-12-01', people, [['ana', 'sara=a']], { type: 'TEAMS' });
    const { stats: all } = computeGroupStats(base([teams]));
    expect(all.get('ana')).toMatchObject({ answers: 1, inSync: 0 });
    expect(all.get('sara')).toMatchObject({ votesReceived: 0, wins: 0 });
  });
});

describe('titleHolders', () => {
  const members = ids.map((id) => member(id));
  const hold = (all: Record<string, Partial<MemberStats>>, list = members) =>
    Object.fromEntries(titleHolders(new Map(Object.entries(all).map(([id, s]) => [id, stats(s)])), list));

  it('no title below the minimum data', () => {
    expect(
      hold({
        ana: { votesReceived: STAR_MIN_VOTES - 1, bestStreak: LOYAL_MIN_STREAK - 1, inSync: 2, messages: 2, photoWins: 1, weeklyAwards: 2 },
        sara: { predictionHits: 4, predictionTotal: ORACLE_MIN_PREDICTIONS - 1 },
      }),
    ).toEqual({});
  });

  it('oracle is the best hit rate with at least 5 scored predictions', () => {
    expect(
      hold({
        ana: { predictionHits: 4, predictionTotal: 4 }, // 100 % but too few
        sara: { predictionHits: 4, predictionTotal: 5 },
        mirza: { predictionHits: 6, predictionTotal: 10 },
      }),
    ).toEqual({ oracle: 'sara' });
    // Same rate → more hits.
    expect(hold({ sara: { predictionHits: 4, predictionTotal: 5 }, mirza: { predictionHits: 8, predictionTotal: 10 } })).toEqual({ oracle: 'mirza' });
    // Nobody is an oracle with zero hits.
    expect(hold({ sara: { predictionHits: 0, predictionTotal: 9 } })).toEqual({});
  });

  it('ties: second criterion, then the longer membership, then the smaller id', () => {
    expect(hold({ ana: { bestStreak: 10, streak: 1 }, sara: { bestStreak: 10, streak: 6 } })).toEqual({ loyal: 'sara' });
    const older = [member('ana'), member('sara', { joinedAt: new Date('2026-10-01T00:00:00Z') }), member('mirza')];
    expect(hold({ ana: { messages: 5 }, sara: { messages: 5 } }, older)).toEqual({ chatterbox: 'sara' });
    expect(hold({ mirza: { messages: 5 }, ana: { messages: 5 } })).toEqual({ chatterbox: 'ana' });
  });

  it('former members never hold a title', () => {
    const list = [member('ana', { leftAt: new Date('2026-12-01T00:00:00Z') }), member('sara'), member('mirza')];
    expect(hold({ ana: { votesReceived: 50 }, sara: { votesReceived: 4 } }, list)).toEqual({ star: 'sara' });
  });
});
