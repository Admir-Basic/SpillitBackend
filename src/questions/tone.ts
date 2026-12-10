import { z } from 'zod';

/**
 * Question tone and group tone (PLAN §5.4). Pure — unit-tested in tone.spec.ts.
 * Applies ONLY to the free daily pool (question of the day, pinned question, premium BONUS slots);
 * purchased packs, own questions and quick games are never filtered.
 */

export const QUESTION_TONES = ['MILD', 'NORMAL', 'SPICY'] as const;
export type QuestionTone = (typeof QUESTION_TONES)[number];

/** MILD = kind / neutral, NORMAL = teasing, SPICY = roast. Shared by the app and admin APIs. */
export const QuestionToneSchema = z.enum(QUESTION_TONES).meta({ id: 'QuestionTone' });

export const DEFAULT_TONE: QuestionTone = 'NORMAL';
/** A SPICY group gets SPICY templates this many times more often. */
export const SPICY_BOOST = 2;

/**
 * Template tones a group may get from the daily pool: MILD → MILD only, NORMAL → MILD + NORMAL, SPICY → all.
 * `null` = no filter (`features.groupTone` is off → every group behaves as before the feature).
 */
export function allowedTones(groupTone: QuestionTone, featureOn: boolean): QuestionTone[] | null {
  if (!featureOn) return null;
  return QUESTION_TONES.slice(0, QUESTION_TONES.indexOf(groupTone) + 1);
}

/** Pick-weight multiplier of a template for a group: SPICY templates ×2 in a SPICY group, otherwise 1. */
export function toneWeight(templateTone: QuestionTone, groupTone: QuestionTone, featureOn: boolean): number {
  return featureOn && groupTone === 'SPICY' && templateTone === 'SPICY' ? SPICY_BOOST : 1;
}
