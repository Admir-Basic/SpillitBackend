import { z } from 'zod';
import { PLAYABLE_TYPES, type TemplateOption } from '../../questions/render.js';
import { QuestionToneSchema } from '../../questions/tone.js';

/**
 * Question template rules shared by the dashboard forms, CSV/JSON import and preview (PLAN §5).
 * Field rules mirror `prisma/seed.ts` (content/packs/*.json format); on top of that every type is checked for the
 * options / placeholders / member minimum the renderer needs, so a bad template can't reach a group.
 */

/** i18n text `{ en, bs }` — English required (fallback language), other locales optional. */
export const AdminI18nText = z
  .object({ en: z.string().trim().min(1).max(500), bs: z.string().trim().max(500).optional() })
  .catchall(z.string().trim().max(500))
  .meta({ id: 'AdminI18nText' });
export type AdminI18nText = z.infer<typeof AdminI18nText>;

/** i18n list `{ en: [...], bs: [...] }` (pack examples). */
export const AdminI18nList = z
  .object({
    en: z.array(z.string().trim().min(1).max(200)).max(5),
    bs: z.array(z.string().trim().min(1).max(200)).max(5).optional(),
  })
  .catchall(z.array(z.string().trim().min(1).max(200)).max(5))
  .meta({ id: 'AdminI18nList' });
export type AdminI18nList = z.infer<typeof AdminI18nList>;

export const AdminQuestionType = z.enum(PLAYABLE_TYPES).meta({ id: 'AdminQuestionType' });
export type AdminQuestionType = z.infer<typeof AdminQuestionType>;

export const AdminAgeRating = z.enum(['ALL', 'AGE_16', 'AGE_18']).meta({ id: 'AdminAgeRating' });

export const AdminQuestionOption = z
  .object({
    key: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .regex(/^[A-Za-z0-9_-]+$/, 'letters, digits, - and _ only'),
    emoji: z.string().trim().max(16).nullish(),
    label: AdminI18nText,
  })
  .meta({ id: 'AdminQuestionOption' });
export type AdminQuestionOption = z.infer<typeof AdminQuestionOption>;

/** Template fields without defaults (PATCH uses `.partial()` of this). */
export const questionShape = {
  type: AdminQuestionType,
  /** With placeholders: DUEL_1V1 `{A}` `{B}`, PREDICT `{X}`, TEAM_2V2 optional `{A}`–`{D}`. */
  text: AdminI18nText,
  options: z.array(AdminQuestionOption).max(4).nullish(),
  isAnonymous: z.boolean(),
  allowSelf: z.boolean(),
  minMembers: z.number().int().min(2).max(30),
  ageRating: AdminAgeRating,
  /** MILD / NORMAL / SPICY (PLAN §5.4) — matters for the daily pool, where the group's tone filters by it. */
  tone: QuestionToneSchema,
  tags: z.array(z.string().trim().min(1).max(30)).max(10),
  /** Pick weight; default by type (member-picking types come up more often, PLAN §5.1). */
  weight: z.number().positive().max(100).nullish(),
  isActive: z.boolean(),
};

/** A full template with the seed defaults (create + import). */
export const QuestionFields = z.object({
  ...questionShape,
  isAnonymous: questionShape.isAnonymous.default(false),
  allowSelf: questionShape.allowSelf.default(true),
  /** Default 3, or 4 for TEAMS / TEAM_2V2. */
  minMembers: questionShape.minMembers.optional(),
  ageRating: questionShape.ageRating.default('ALL'),
  tone: questionShape.tone.default('NORMAL'),
  tags: questionShape.tags.default([]),
  isActive: questionShape.isActive.default(true),
});
export type QuestionFields = z.infer<typeof QuestionFields>;

export interface QuestionIssue {
  path: string;
  message: string;
}

const PLACEHOLDER = /\{([A-Z])\}/g;
const REQUIRED_PLACEHOLDERS: Partial<Record<AdminQuestionType, string[]>> = { DUEL_1V1: ['A', 'B'], PREDICT: ['X'] };
const ALLOWED_PLACEHOLDERS: Partial<Record<AdminQuestionType, string[]>> = {
  DUEL_1V1: ['A', 'B'],
  PREDICT: ['X'],
  TEAM_2V2: ['A', 'B', 'C', 'D'],
};
/** Types whose template stores no options (members are the answers, or — WRITE — everyone types an answer). */
export const NO_OPTIONS: AdminQuestionType[] = ['PICK_ONE', 'PICK_MANY', 'ROLE', 'DUEL_1V1', 'TEAM_2V2', 'WRITE'];

/** WRITE ("Napiši odgovor", PLAN §3.14) is never played in a quick game, so a QUICK pack cannot hold it. */
export const WRITE_IN_QUICK_PACK: QuestionIssue = { path: 'type', message: 'WRITE questions cannot be in a quick game (QUICK) pack' };

export const DEFAULT_YES_NO_OPTIONS: TemplateOption[] = [
  { key: 'yes', emoji: '👍', label: { en: 'Yes', bs: 'Da' } },
  { key: 'no', emoji: '👎', label: { en: 'No', bs: 'Ne' } },
];

/** Per-type checks (PLAN §5): options count, placeholders in every locale, member minimum. */
export function questionIssues(q: {
  type: AdminQuestionType;
  text: Record<string, string | undefined>;
  options?: { key: string }[] | null;
  minMembers?: number | null;
}): QuestionIssue[] {
  const issues: QuestionIssue[] = [];
  const options = q.options ?? [];
  const n = options.length;
  const need = (ok: boolean, message: string) => {
    if (!ok) issues.push({ path: 'options', message });
  };

  switch (q.type) {
    case 'YES_NO':
      need(n === 0 || n === 2, 'YES_NO needs exactly 2 options (or none for the default Yes / No)');
      break;
    case 'WOULD_YOU_RATHER':
      need(n === 2, 'WOULD_YOU_RATHER needs exactly 2 options');
      break;
    case 'OPTIONS':
    case 'PREDICT':
      need(n >= 2 && n <= 4, `${q.type} needs 2–4 options`);
      break;
    case 'TEAMS':
      need(n === 2, 'TEAMS needs exactly 2 team options');
      break;
    case 'WRITE':
      need(n === 0, 'WRITE takes no options (everyone writes an answer)');
      break;
    default:
      need(n === 0, `${q.type} takes no options (members are the answers)`);
  }
  if (n > 0 && new Set(options.map((o) => o.key)).size !== n) {
    issues.push({ path: 'options', message: 'Option keys must be unique' });
  }

  if ((q.type === 'TEAMS' || q.type === 'TEAM_2V2') && q.minMembers != null && q.minMembers < 4) {
    issues.push({ path: 'minMembers', message: `${q.type} needs minMembers ≥ 4` });
  }

  const required = REQUIRED_PLACEHOLDERS[q.type] ?? [];
  const allowed = ALLOWED_PLACEHOLDERS[q.type] ?? [];
  for (const [locale, value] of Object.entries(q.text)) {
    if (!value) continue;
    const used = new Set([...value.matchAll(PLACEHOLDER)].map((m) => m[1]!));
    for (const p of required) {
      if (!used.has(p)) issues.push({ path: `text.${locale}`, message: `${q.type} needs {${p}} in the text` });
    }
    for (const p of used) {
      if (!allowed.includes(p)) issues.push({ path: `text.${locale}`, message: `{${p}} is not a placeholder of ${q.type}` });
    }
  }
  return issues;
}

/** Import row = seed field rules + per-type checks. */
export const QuestionImportRow = QuestionFields.superRefine((q, ctx) => {
  for (const issue of questionIssues(q)) {
    ctx.addIssue({ code: 'custom', path: issue.path.split('.'), message: issue.message });
  }
});

/** Same default weights as the seed (PLAN §5.1). */
export function defaultWeight(type: AdminQuestionType): number {
  if (type === 'PICK_ONE' || type === 'PICK_MANY' || type === 'ROLE') return 3;
  if (type === 'DUEL_1V1' || type === 'TEAM_2V2' || type === 'PREDICT') return 2;
  return 1;
}

/** Drops empty translations (`bs: ""` = not translated yet). */
export function cleanI18n<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0)),
  ) as T;
}

/** Options as stored in QuestionTemplate.options (null for member-picking types, default Yes/No for YES_NO). */
export function storedOptions(type: AdminQuestionType, options: AdminQuestionOption[] | null | undefined): TemplateOption[] | null {
  if (NO_OPTIONS.includes(type)) return null;
  if (!options?.length) return type === 'YES_NO' ? DEFAULT_YES_NO_OPTIONS : null;
  return options.map((o) => ({ key: o.key, emoji: o.emoji ?? null, label: cleanI18n(o.label) }));
}

/** Seed rule: 2-vs-2 and team questions need at least 4 members (default 4 for them, 3 otherwise). */
export function storedMinMembers(type: AdminQuestionType, minMembers: number | null | undefined): number {
  const teams = type === 'TEAM_2V2' || type === 'TEAMS';
  return teams ? Math.max(4, minMembers ?? 4) : (minMembers ?? 3);
}
