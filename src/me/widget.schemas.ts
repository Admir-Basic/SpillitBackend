import { z } from 'zod';

/**
 * Home-screen widget data (PLAN §3.18): my groups with the state of the question of the day. Never options, results
 * or anything about other members.
 */
export const WidgetQuestionState = z.enum(['NEW', 'ANSWERED', 'NONE']).meta({ id: 'WidgetQuestionState' });

export const WidgetGroup = z
  .object({
    id: z.uuid(),
    name: z.string(),
    /** NEW = a question of the day is waiting for my vote; ANSWERED = I voted, still open; NONE = nothing open. */
    state: WidgetQuestionState,
    /** The open question of the day (to deep-link); null when state is NONE. */
    questionId: z.uuid().nullable(),
    /**
     * Question text in my language. Null when state is NONE — and while the question has not been revealed by anyone
     * yet (the same rule as `Question.text`: "Reveal question" comes first).
     */
    questionText: z.string().nullable(),
    /** My streak in this group (the number shown on the group screen). */
    streak: z.number().int(),
    closesAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'WidgetGroup' });
export type WidgetGroup = z.infer<typeof WidgetGroup>;

export const MyWidget = z
  .object({
    /** Most recently active first, at most 10. Empty when `features.widgets` is off. */
    groups: z.array(WidgetGroup),
    generatedAt: z.iso.datetime(),
  })
  .meta({ id: 'MyWidget' });
export type MyWidget = z.infer<typeof MyWidget>;
