import { pickWeighted } from './render.js';
import { allowedTones, QuestionToneSchema, SPICY_BOOST, toneWeight, type QuestionTone } from './tone.js';

describe('allowedTones', () => {
  it('MILD group → only MILD', () => {
    expect(allowedTones('MILD', true)).toEqual(['MILD']);
  });

  it('NORMAL group → MILD + NORMAL', () => {
    expect(allowedTones('NORMAL', true)).toEqual(['MILD', 'NORMAL']);
  });

  it('SPICY group → everything', () => {
    expect(allowedTones('SPICY', true)).toEqual(['MILD', 'NORMAL', 'SPICY']);
  });

  it('feature off → no filter, whatever the group tone', () => {
    for (const tone of ['MILD', 'NORMAL', 'SPICY'] as const) expect(allowedTones(tone, false)).toBeNull();
  });
});

describe('toneWeight', () => {
  it('doubles SPICY templates only in a SPICY group', () => {
    expect(toneWeight('SPICY', 'SPICY', true)).toBe(SPICY_BOOST);
    expect(SPICY_BOOST).toBe(2);
    expect(toneWeight('NORMAL', 'SPICY', true)).toBe(1);
    expect(toneWeight('MILD', 'SPICY', true)).toBe(1);
    expect(toneWeight('SPICY', 'NORMAL', true)).toBe(1);
    expect(toneWeight('MILD', 'MILD', true)).toBe(1);
  });

  it('feature off → no boost', () => {
    expect(toneWeight('SPICY', 'SPICY', false)).toBe(1);
  });
});

describe('QuestionToneSchema', () => {
  it('accepts the three tones only', () => {
    expect(QuestionToneSchema.safeParse('MILD').success).toBe(true);
    expect(QuestionToneSchema.safeParse('HOT').success).toBe(false);
  });
});

describe('pickWeighted with the tone multiplier', () => {
  const t = (id: string, tone: QuestionTone) => ({ id, tone, weight: 1, ratingUp: 0, ratingDown: 0 });
  const items = [t('mild', 'MILD'), t('spicy', 'SPICY')];

  it('a SPICY group picks the SPICY template 2 out of 3 times', () => {
    const boost = (x: (typeof items)[number]) => toneWeight(x.tone, 'SPICY', true);
    // Weights: mild 1, spicy 2 → [0, 1/3) mild, [1/3, 1) spicy.
    expect(pickWeighted(items, () => 0.2, boost)?.id).toBe('mild');
    expect(pickWeighted(items, () => 0.4, boost)?.id).toBe('spicy');
    expect(pickWeighted(items, () => 0.9, boost)?.id).toBe('spicy');
  });

  it('without a multiplier the split stays 50/50', () => {
    expect(pickWeighted(items, () => 0.4)?.id).toBe('mild');
    expect(pickWeighted(items, () => 0.6)?.id).toBe('spicy');
  });
});
