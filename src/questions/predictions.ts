import type { QuestionType } from '../generated/prisma/enums.js';
import type { StoredOption } from './render.js';
import { tally } from './results.js';

/** "Pogodi ishod" (PLAN §3.9): scoring the predictions of one closed question. Pure — unit-tested in predictions.spec.ts. */

export interface PredictionAnswer {
  id: string;
  userId: string;
  choice: string[];
  /** Option key the voter expects to win; null = no prediction. */
  prediction: string | null;
}

export interface PredictionScore {
  /** No votes, or an anonymous question below the minimum vote count: nobody is scored (predictionCorrect stays null). */
  void: boolean;
  /** Answers whose prediction is among the winners (a tie makes every winner count). */
  hits: { answerId: string; userId: string }[];
  /** Answer ids with a wrong prediction. */
  misses: string[];
}

export function scorePredictions(
  q: { type: QuestionType; isAnonymous: boolean; options: StoredOption[] },
  answers: PredictionAnswer[],
  anonymousMinVotes: number,
): PredictionScore {
  const none: PredictionScore = { void: true, hits: [], misses: [] };
  // TEAMS has no single winning option, WRITE has no options at all (neither ever stores predictions).
  if (q.type === 'TEAMS' || q.type === 'WRITE') return none;
  const t = tally(q.options, answers, { isAnonymous: q.isAnonymous, anonymousMinVotes });
  if (t.hidden || t.totalVotes === 0 || t.winnerKeys.length === 0) return none;

  const winners = new Set(t.winnerKeys);
  const score: PredictionScore = { void: false, hits: [], misses: [] };
  for (const a of answers) {
    if (a.prediction === null) continue;
    if (winners.has(a.prediction)) score.hits.push({ answerId: a.id, userId: a.userId });
    else score.misses.push(a.id);
  }
  return score;
}
