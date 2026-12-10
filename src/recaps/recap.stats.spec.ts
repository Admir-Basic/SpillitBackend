import { computeRecap, latestFinishedPeriod, median, type RecapQuestionInput } from './recap.stats.js';

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const at = (sec: number) => new Date(Date.UTC(2026, 10, 1, 9, 0, sec));
const member = (id: string) => ({ key: id, kind: 'member' as const, userId: id, nickname: id });
const members = ['a', 'b', 'c'].map((userId) => ({
  userId,
  joinedAt: d('2026-10-01'),
  leftAt: null,
  streak: userId === 'c' ? 4 : 1,
  bestStreak: userId === 'b' ? 9 : 2,
}));

function q(id: string, over: Partial<RecapQuestionInput>): RecapQuestionInput {
  return {
    id,
    forDate: d('2026-11-01'),
    type: 'PICK_ONE',
    isAnonymous: false,
    options: ['a', 'b', 'c'].map(member),
    renderedText: { en: id, bs: id },
    startedAt: at(0),
    messagesCount: 0,
    answers: [],
    ratings: [],
    ...over,
  };
}

describe('computeRecap', () => {
  it('returns null without answered questions', () => {
    expect(computeRecap({ questions: [q('q1', {})], messages: [], members })).toBeNull();
  });

  it('computes per-person stats and ignores anonymous questions for them', () => {
    const questions = [
      q('q1', {
        answers: [
          { userId: 'a', choice: ['b'], createdAt: at(10) },
          { userId: 'b', choice: ['c'], createdAt: at(50) },
          { userId: 'c', choice: ['b'], createdAt: at(20) },
        ],
        ratings: [1, 1],
      }),
      q('q2', {
        answers: [
          { userId: 'a', choice: ['c'], createdAt: at(5) },
          { userId: 'b', choice: ['c'], createdAt: at(40) },
        ],
        messagesCount: 4,
      }),
      q('q3', {
        answers: [
          { userId: 'a', choice: ['b'], createdAt: at(30) },
          { userId: 'c', choice: ['b'], createdAt: at(1) },
        ],
      }),
      // Anonymous: everyone picks "a" — must not make "a" most picked or a winner.
      q('anon', {
        isAnonymous: true,
        ratings: [1, 1, 1, 1],
        answers: ['a', 'b', 'c'].map((userId) => ({ userId, choice: ['a'], createdAt: at(0) })),
      }),
    ];
    const r = computeRecap({
      questions,
      messages: [
        { userId: 'a', isAnonymousQuestion: false, reactions: 1 },
        { userId: 'a', isAnonymousQuestion: false, reactions: 0 },
        { userId: 'b', isAnonymousQuestion: false, reactions: 5 },
        { userId: 'c', isAnonymousQuestion: true, reactions: 9 },
      ],
      members,
    })!;

    expect(r.questionsAnswered).toBe(4);
    expect(r.totalVotes).toBe(10);
    expect(r.messages).toBe(4);
    expect(r.participationPct).toBe(Math.round((10 / 12) * 100));
    expect(r.mostPicked).toEqual({ userId: 'b', count: 4 });
    expect(r.mostWins).toEqual({ userId: 'b', count: 2 });
    expect(r.fastestVoter).toEqual({ userId: 'a', medianSeconds: 10, answers: 3 });
    expect(r.longestStreak).toEqual({ userId: 'b', days: 9 });
    expect(r.chattiest).toEqual({ userId: 'a', count: 2 });
    expect(r.mostReactions).toEqual({ userId: 'b', count: 5 });
    expect(r.topQuestions.map((t) => t.questionId)).toEqual(['anon', 'q1', 'q2']);
    expect(r.topQuestions[0]!.winners).toEqual([]);
    expect(r.topQuestions[1]!.winners).toEqual([{ kind: 'member', userId: 'b' }]);
  });
});

describe('latestFinishedPeriod', () => {
  it('is null during the first 30 days, then the last full period', () => {
    expect(latestFinishedPeriod(d('2026-01-01'), d('2026-01-30'))).toBeNull();
    expect(latestFinishedPeriod(d('2026-01-01'), d('2026-01-31'))).toEqual({ start: d('2026-01-01'), end: d('2026-01-31') });
    expect(latestFinishedPeriod(d('2026-01-01'), d('2026-03-15'))).toEqual({ start: d('2026-01-31'), end: d('2026-03-02') });
  });

  it('median', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });
});
