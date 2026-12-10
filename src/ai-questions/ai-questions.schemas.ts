import { z } from 'zod';
import { AI_QUESTION_TYPES } from './ai-questions.validate.js';

/** "Pitanja o vašoj ekipi (AI)" — PLAN §3.15. */

export const AiQuestionType = z.enum(AI_QUESTION_TYPES).meta({ id: 'AiQuestionType' });

export const AiQuestionsStatus = z
  .object({
    /** Feature flag on AND the server has a provider key. */
    enabled: z.boolean(),
    /** Coins per batch (`prices.aiQuestions`), however many questions the admin keeps. */
    price: z.number().int(),
    /** Premium group: the next batch is free (first one in 7 days). */
    free: z.boolean(),
    /** Questions per batch (`limits.aiQuestionsPerBatch`). */
    batchSize: z.number().int(),
    /** Batches the group can still generate in the current 7 days. */
    generationsLeft: z.number().int(),
    /** AI questions of this group that are not closed yet. */
    queued: z.number().int(),
  })
  .meta({ id: 'AiQuestionsStatus' });
export type AiQuestionsStatus = z.infer<typeof AiQuestionsStatus>;

export const AiDraftQuestion = z
  .object({
    /** Stable within the draft; sent back in `keys` for the questions to keep. */
    key: z.string(),
    type: AiQuestionType,
    text: z.string(),
    /** OPTIONS / WOULD_YOU_RATHER answers. PICK_ONE = members, YES_NO = Yes / No, WRITE = free text. */
    options: z.array(z.string()).optional(),
  })
  .meta({ id: 'AiDraftQuestion' });

export const AiQuestionsPreview = z
  .object({
    draftId: z.uuid(),
    questions: z.array(AiDraftQuestion),
    price: z.number().int(),
    /** Confirming this draft will cost nothing (premium group's free weekly batch) — re-checked on confirm. */
    free: z.boolean(),
    /** The draft is kept on the server until then; afterwards confirm answers AI_DRAFT_EXPIRED. */
    expiresAt: z.iso.datetime(),
  })
  .meta({ id: 'AiQuestionsPreview' });
export type AiQuestionsPreview = z.infer<typeof AiQuestionsPreview>;

export const AiQuestionsConfirmRequest = z
  .object({
    draftId: z.uuid(),
    /** Keys of the questions to keep — at least one. The price is per batch. */
    keys: z.array(z.string().min(1).max(16)).min(1).max(20),
    /** Client-generated, reused on retry — charged once. */
    idempotencyKey: z.string().min(8).max(64),
  })
  .meta({ id: 'AiQuestionsConfirmRequest' });
export type AiQuestionsConfirmRequest = z.infer<typeof AiQuestionsConfirmRequest>;

export const AiQuestionsConfirmResult = z
  .object({
    questionIds: z.array(z.uuid()),
    balance: z.number().int(),
    paidCoins: z.number().int(),
  })
  .meta({ id: 'AiQuestionsConfirmResult' });
export type AiQuestionsConfirmResult = z.infer<typeof AiQuestionsConfirmResult>;
