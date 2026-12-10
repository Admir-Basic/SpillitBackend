import type { StoredOption } from './render.js';
import { scorePredictions, type PredictionAnswer } from './predictions.js';

const yesNo: StoredOption[] = [
  { key: 'yes', kind: 'option', emoji: null, label: { en: 'Yes' } },
  { key: 'no', kind: 'option', emoji: null, label: { en: 'No' } },
];
const a = (userId: string, choice: string, prediction: string | null): PredictionAnswer => ({
  id: `a-${userId}`,
  userId,
  choice: [choice],
  prediction,
});

describe('scorePredictions', () => {
  it('a prediction is a hit when its option wins; answers without a prediction are not scored', () => {
    const s = scorePredictions(
      { type: 'YES_NO', isAnonymous: false, options: yesNo },
      [a('u1', 'yes', 'yes'), a('u2', 'yes', 'no'), a('u3', 'no', null)],
      3,
    );
    expect(s).toEqual({ void: false, hits: [{ answerId: 'a-u1', userId: 'u1' }], misses: ['a-u2'] });
  });

  it('a tie makes every winning option count', () => {
    const s = scorePredictions(
      { type: 'YES_NO', isAnonymous: false, options: yesNo },
      [a('u1', 'yes', 'yes'), a('u2', 'no', 'no')],
      3,
    );
    expect(s.hits.map((h) => h.userId)).toEqual(['u1', 'u2']);
    expect(s.misses).toEqual([]);
  });

  it('void: no votes, a hidden anonymous aggregate, or TEAMS', () => {
    expect(scorePredictions({ type: 'YES_NO', isAnonymous: false, options: yesNo }, [], 3).void).toBe(true);
    const two = [a('u1', 'yes', 'yes'), a('u2', 'yes', 'yes')];
    expect(scorePredictions({ type: 'YES_NO', isAnonymous: true, options: yesNo }, two, 3)).toEqual({ void: true, hits: [], misses: [] });
    expect(scorePredictions({ type: 'TEAMS', isAnonymous: false, options: yesNo }, two, 3).void).toBe(true);
    // The same anonymous question with enough votes is scored.
    const three = [...two, a('u3', 'no', 'no')];
    const s = scorePredictions({ type: 'YES_NO', isAnonymous: true, options: yesNo }, three, 3);
    expect(s.void).toBe(false);
    expect(s.hits).toHaveLength(2);
    expect(s.misses).toEqual(['a-u3']);
  });
});
