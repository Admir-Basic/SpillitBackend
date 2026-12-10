import type { StoredOption } from '../questions/render.js';
import { parseDate } from '../common/time.js';
import {
  computeWeeklyAwards,
  dueWeekStart,
  questionOutcome,
  weekStartOf,
  type AwardMemberInput,
  type AwardQuestionInput,
  type StoredAward,
} from './awards.stats.js';

const START = new Date('2026-12-07T08:00:00Z');
const people: StoredOption[] = ['ana', 'sara', 'mirza'].map((id) => ({ key: id, kind: 'member', userId: id, nickname: id }));
const yesNo: StoredOption[] = [
  { key: 'yes', kind: 'option', emoji: null, label: { en: 'Yes' } },
  { key: 'no', kind: 'option', emoji: null, label: { en: 'No' } },
];
const members: AwardMemberInput[] = ['ana', 'sara', 'mirza'].map((userId) => ({
  userId,
  joinedAt: new Date('2026-12-01T00:00:00Z'),
  leftAt: null,
}));

/** `votes`: [voter, choice, seconds after the question started, predictionCorrect?]. */
function question(
  id: string,
  options: StoredOption[],
  votes: [string, string, number, (boolean | null)?][],
  extra: Partial<AwardQuestionInput> = {},
): AwardQuestionInput {
  return {
    id,
    type: options === yesNo ? 'YES_NO' : 'PICK_ONE',
    isAnonymous: false,
    options,
    startedAt: START,
    answers: votes.map(([userId, choice, seconds, predictionCorrect]) => ({
      userId,
      choice: [choice],
      createdAt: new Date(START.getTime() + seconds * 1000),
      predictionCorrect: predictionCorrect ?? null,
    })),
    ...extra,
  };
}

const award = (awards: StoredAward[], key: string) => awards.find((a) => a.key === key) ?? null;

describe('computeWeeklyAwards', () => {
  const questions = [
    question('q1', people, [
      ['ana', 'sara', 50, true],
      ['sara', 'mirza', 60, false],
      ['mirza', 'sara', 5, true],
    ]),
    question('q2', people, [
      ['ana', 'sara', 50, true],
      ['sara', 'ana', 60, false],
      ['mirza', 'sara', 5],
    ]),
    question('q3', yesNo, [
      ['ana', 'yes', 50],
      ['sara', 'yes', 60],
      ['mirza', 'no', 5],
    ]),
  ];

  it('hands out every award from one week of answers', () => {
    const data = computeWeeklyAwards({
      questions,
      messages: [
        { userId: 'sara', isAnonymousQuestion: false },
        { userId: 'sara', isAnonymousQuestion: false },
        { userId: 'ana', isAnonymousQuestion: false },
        { userId: null, isAnonymousQuestion: false },
      ],
      members,
      photo: { userId: 'mirza', votes: 2 },
    });
    expect(data?.totals).toEqual({ questions: 3, answers: 9, participationPct: 100 });
    expect(data?.awards).toEqual([
      { key: 'star', userId: 'sara', value: 4 },
      { key: 'inSync', userId: 'ana', value: 3 },
      { key: 'oracle', userId: 'ana', value: 2 },
      // Everyone answered 3 times → the fastest on average wins.
      { key: 'alwaysThere', userId: 'mirza', value: 3 },
      { key: 'chatterbox', userId: 'sara', value: 2 },
      { key: 'photo', userId: 'mirza', value: 2 },
    ]);
  });

  it('needs 3 answered questions unless the caller lowers the minimum', () => {
    const two = { questions: questions.slice(0, 2), messages: [], members, photo: null };
    expect(computeWeeklyAwards(two)).toBeNull();
    expect(computeWeeklyAwards(two, { minQuestions: 1 })?.totals.questions).toBe(2);
    // Questions nobody answered don't count towards the minimum.
    expect(computeWeeklyAwards({ ...two, questions: [...two.questions, question('empty', people, [])] })).toBeNull();
    expect(computeWeeklyAwards({ ...two, questions: [] }, { minQuestions: 0 })).toBeNull();
  });

  it('anonymous questions count in the totals but never per person', () => {
    const anon = (id: string) =>
      question(
        id,
        people,
        [
          ['ana', 'mirza', 1, true],
          ['sara', 'mirza', 1, true],
          ['mirza', 'ana', 1, true],
        ],
        { isAnonymous: true },
      );
    const data = computeWeeklyAwards({
      questions: [anon('a1'), anon('a2'), anon('a3')],
      messages: [{ userId: 'ana', isAnonymousQuestion: true }],
      members,
      photo: null,
    });
    expect(data?.totals).toEqual({ questions: 3, answers: 9, participationPct: 100 });
    expect(data?.awards).toEqual([]);
  });

  it('awards with no data are simply missing; participation counts members eligible at the time', () => {
    const late: AwardMemberInput = { userId: 'late', joinedAt: new Date('2026-12-08T00:00:00Z'), leftAt: null };
    const data = computeWeeklyAwards(
      { questions: [question('q', yesNo, [['ana', 'yes', 10]])], messages: [], members: [...members, late], photo: null },
      { minQuestions: 1 },
    );
    // 1 of the 3 members who were in the group when the question started.
    expect(data?.totals.participationPct).toBe(33);
    expect(data?.awards.map((a) => a.key)).toEqual(['alwaysThere']);
    // A single vote is not "in sync" with anyone.
    expect(award(data!.awards, 'inSync')).toBeNull();
  });

  it('ties go to the smaller user id', () => {
    const data = computeWeeklyAwards(
      {
        questions: [
          question('q', people, [
            ['ana', 'sara', 10],
            ['sara', 'mirza', 10],
          ]),
        ],
        messages: [],
        members,
        photo: null,
      },
      { minQuestions: 1 },
    );
    expect(award(data!.awards, 'star')).toEqual({ key: 'star', userId: 'mirza', value: 1 });
    expect(award(data!.awards, 'alwaysThere')).toEqual({ key: 'alwaysThere', userId: 'ana', value: 1 });
  });
});

describe('questionOutcome', () => {
  it('TEAMS and anonymous questions have no winners and no per-member votes', () => {
    const answers = [{ userId: 'ana', choice: ['sara'] }];
    for (const q of [
      { type: 'TEAMS' as const, isAnonymous: false },
      { type: 'PICK_ONE' as const, isAnonymous: true },
    ]) {
      const o = questionOutcome({ ...q, options: people, answers });
      expect(o.winnerKeys).toEqual([]);
      expect(o.votesFor.size).toBe(0);
      expect(o.inSyncUserIds).toEqual([]);
    }
  });

  it('reports winners, votes and who voted with the winner', () => {
    const o = questionOutcome({
      type: 'PICK_ONE',
      isAnonymous: false,
      options: people,
      answers: [
        { userId: 'ana', choice: ['sara'] },
        { userId: 'mirza', choice: ['sara'] },
        { userId: 'sara', choice: ['ana'] },
      ],
    });
    expect(o.winnerUserIds).toEqual(['sara']);
    expect([...o.votesFor]).toEqual([
      ['sara', 2],
      ['ana', 1],
    ]);
    expect(o.inSyncUserIds).toEqual(['ana', 'mirza']);
    expect(o.percentByKey.get('sara')).toBe(67);
  });
});

describe('weeks', () => {
  it('weekStartOf returns the Monday of the week', () => {
    expect(weekStartOf(parseDate('2026-12-07'))).toEqual(parseDate('2026-12-07')); // Monday
    expect(weekStartOf(parseDate('2026-12-09'))).toEqual(parseDate('2026-12-07'));
    expect(weekStartOf(parseDate('2026-12-13'))).toEqual(parseDate('2026-12-07')); // Sunday
    expect(weekStartOf(parseDate('2026-12-14'))).toEqual(parseDate('2026-12-14'));
  });

  it('dueWeekStart: Sunday after the awards hour, Monday as catch-up, otherwise nothing', () => {
    expect(dueWeekStart(parseDate('2026-12-13'), false)).toBeNull();
    expect(dueWeekStart(parseDate('2026-12-13'), true)).toEqual(parseDate('2026-12-07'));
    expect(dueWeekStart(parseDate('2026-12-14'), false)).toEqual(parseDate('2026-12-07'));
    expect(dueWeekStart(parseDate('2026-12-14'), true)).toEqual(parseDate('2026-12-07'));
    expect(dueWeekStart(parseDate('2026-12-15'), true)).toBeNull();
    expect(dueWeekStart(parseDate('2026-12-12'), true)).toBeNull();
  });
});
