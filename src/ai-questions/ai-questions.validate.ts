import { z } from 'zod';
import { questionIssues, type AdminQuestionType } from '../admin/content/question-rules.js';

/**
 * Checks what the model returned before an admin ever sees it (PLAN §3.15). Pure — unit-tested in
 * ai-questions.validate.spec.ts. Invalid questions are dropped; the caller rejects the batch when too few survive.
 */

export const AI_QUESTION_TYPES = ['PICK_ONE', 'YES_NO', 'OPTIONS', 'WOULD_YOU_RATHER', 'WRITE'] as const;
export type AiQuestionType = (typeof AI_QUESTION_TYPES)[number];

/** A batch with fewer valid questions than this is rejected (and costs nothing). */
export const MIN_VALID_QUESTIONS = 3;
export const OPTION_MAX_LENGTH = 40;
const TEXT_MIN_LENGTH = 5;

export interface DraftQuestion {
  key: string;
  type: AiQuestionType;
  text: string;
  /** OPTIONS (2–4) and WOULD_YOU_RATHER (2) only. */
  options?: string[];
}

export interface ValidateContext {
  /** Max questions to keep (limits.aiQuestionsPerBatch). */
  count: number;
  /** limits.customQuestionMaxLength. */
  maxLength: number;
  bannedWords: string[];
  /** Current member nicknames — a PICK_ONE must not name one of them. */
  nicknames: string[];
}

const RawQuestion = z.object({
  type: z.enum(AI_QUESTION_TYPES),
  text: z.string(),
  options: z.array(z.string()).nullish(),
});
const RawOutput = z.object({ questions: z.array(z.unknown()) });

const TYPES_WITH_OPTIONS: readonly AiQuestionType[] = ['OPTIONS', 'WOULD_YOU_RATHER'];

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const lower = (s: string) => s.toLocaleLowerCase();
const tokens = (s: string) => lower(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** Same text apart from case, punctuation and spacing. */
const fingerprint = (s: string) => tokens(s).join(' ');

/** Same matching as the own-question filter: single words match whole tokens, phrases match as substrings. */
export function hasBannedWord(texts: string[], bannedWords: string[]): boolean {
  if (bannedWords.length === 0) return false;
  const haystack = lower(texts.join(' '));
  const set = new Set(tokens(haystack));
  return bannedWords.some((word) => {
    const w = lower(word).trim();
    if (!w) return false;
    return w.includes(' ') ? haystack.includes(w) : set.has(w);
  });
}

/** Does the text name a member? Whole-word match, so "Ana" does not hit "banana". */
export function mentionsNickname(text: string, nicknames: string[]): boolean {
  const padded = ` ${tokens(text).join(' ')} `;
  return nicknames.some((n) => {
    const nick = tokens(n).join(' ');
    return nick.length >= 2 && padded.includes(` ${nick} `);
  });
}

export function validateAiQuestions(output: unknown, ctx: ValidateContext): DraftQuestion[] {
  const parsed = RawOutput.safeParse(output);
  if (!parsed.success) return [];

  const kept: Omit<DraftQuestion, 'key'>[] = [];
  const seen = new Set<string>();

  for (const item of parsed.data.questions) {
    const raw = RawQuestion.safeParse(item);
    if (!raw.success) continue;
    const type = raw.data.type;
    const text = clean(raw.data.text);
    const withOptions = TYPES_WITH_OPTIONS.includes(type);
    // Member-picking, yes/no and written questions take no options of their own — whatever the model put there is ignored.
    const options = withOptions ? (raw.data.options ?? []).map(clean) : [];

    if (text.length < TEXT_MIN_LENGTH || text.length > ctx.maxLength) continue;
    if (/[{}<>]/.test(text) || options.some((o) => /[{}<>]/.test(o))) continue;
    if (options.some((o) => o.length < 1 || o.length > OPTION_MAX_LENGTH)) continue;
    if (new Set(options.map(fingerprint)).size !== options.length) continue;

    // The same per-type rules admin-written templates pass (options count, placeholders).
    const issues = questionIssues({
      // WRITE takes no options and no placeholders, exactly like the member-picking types.
      type: type as AdminQuestionType,
      text: { en: text },
      options: options.map((_, i) => ({ key: `o${i + 1}` })),
    });
    if (issues.length > 0) continue;

    if (type === 'PICK_ONE' && mentionsNickname(text, ctx.nicknames)) continue;
    if (hasBannedWord([text, ...options], ctx.bannedWords)) continue;

    const fp = fingerprint(text);
    if (!fp || seen.has(fp)) continue;
    seen.add(fp);

    kept.push({ type, text, ...(withOptions ? { options } : {}) });
    if (kept.length >= ctx.count) break;
  }

  return kept.map((q, i) => ({ key: `q${i + 1}`, ...q }));
}
