import type { QuestionType } from '../generated/prisma/enums.js';
import type { I18nText } from '../common/i18n.js';

/**
 * Turning a QuestionTemplate into a concrete GroupQuestion with the group's current members (PLAN §5).
 * Pure functions — unit-tested in render.spec.ts.
 */

/** Option as stored in GroupQuestion.options. Member options keep a nickname snapshot for history. */
export type StoredOption =
  | { key: string; kind: 'member'; userId: string; nickname: string }
  | { key: string; kind: 'option'; emoji: string | null; label: I18nText }
  /** TEAM_2V2: a generated pair of members. */
  | { key: string; kind: 'team'; members: RenderMember[] };

/** Option as written in QuestionTemplate.options (content/packs/*.json). */
export interface TemplateOption {
  key: string;
  emoji?: string | null;
  label: I18nText;
}

export interface RenderTemplate {
  type: QuestionType;
  text: I18nText;
  options: TemplateOption[] | null;
}

export interface RenderMember {
  userId: string;
  nickname: string;
}

export interface RenderedQuestion {
  text: I18nText;
  options: StoredOption[];
}

/**
 * Template types the dispatcher can pick. CUSTOM questions are written by members (Faza 3).
 * TEAMS stores the two team options followed by one 'member' entry per member to distribute (see teamsParts).
 */
export const PLAYABLE_TYPES = [
  'PICK_ONE',
  'PICK_MANY',
  'YES_NO',
  'OPTIONS',
  'WOULD_YOU_RATHER',
  'DUEL_1V1',
  'PREDICT',
  'ROLE',
  'TEAM_2V2',
  'TEAMS',
  'WRITE',
] as const satisfies readonly QuestionType[];

/**
 * WRITE ("Napiši odgovor", PLAN §3.14) has no options: everyone types a short answer. It is never played in a quick
 * game (QUICK packs must not contain it; replays of daily packs skip it).
 */
export const QUICK_PLAYABLE_TYPES = PLAYABLE_TYPES.filter((t) => t !== 'WRITE');

export const MULTI_SELECT_TYPES: readonly QuestionType[] = ['PICK_MANY'];

const DEFAULT_YES_NO: TemplateOption[] = [
  { key: 'yes', emoji: '👍', label: { en: 'Yes', bs: 'Da' } },
  { key: 'no', emoji: '👎', label: { en: 'No', bs: 'Ne' } },
];

export class RenderError extends Error {}

function shuffle<T>(items: T[], rng: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

function fill(text: I18nText, vars: Record<string, string>): I18nText {
  const out: I18nText = {};
  for (const [locale, value] of Object.entries(text)) {
    out[locale] = value.replace(/\{([A-Z])\}/g, (m, name: string) => vars[name] ?? m);
  }
  return out;
}

const memberOption = (m: RenderMember): StoredOption => ({
  key: m.userId,
  kind: 'member',
  userId: m.userId,
  nickname: m.nickname,
});

const templateOptions = (options: TemplateOption[]): StoredOption[] =>
  options.map((o) => ({ key: o.key, kind: 'option', emoji: o.emoji ?? null, label: o.label }));

export interface RenderOptions {
  /** PREDICT: who `{X}` is, instead of a random member (hot seat, PLAN §3.8). Need not be one of `members`. */
  forcedX?: RenderMember;
}

export function renderQuestion(
  template: RenderTemplate,
  members: RenderMember[],
  rng: () => number = Math.random,
  opts: RenderOptions = {},
): RenderedQuestion {
  const byName = [...members].sort((a, b) => a.nickname.localeCompare(b.nickname));

  switch (template.type) {
    case 'PICK_ONE':
    case 'PICK_MANY':
    case 'ROLE':
      return { text: template.text, options: byName.map(memberOption) };

    case 'YES_NO':
      return { text: template.text, options: templateOptions(template.options?.length ? template.options : DEFAULT_YES_NO) };

    case 'OPTIONS':
    case 'WOULD_YOU_RATHER':
      if (!template.options || template.options.length < 2) throw new RenderError(`${template.type} needs ≥ 2 options`);
      return { text: template.text, options: templateOptions(template.options) };

    case 'DUEL_1V1': {
      if (members.length < 2) throw new RenderError('DUEL_1V1 needs 2 members');
      const [a, b] = shuffle(members, rng) as [RenderMember, RenderMember];
      return { text: fill(template.text, { A: a.nickname, B: b.nickname }), options: [a, b].map(memberOption) };
    }

    case 'PREDICT': {
      if (!template.options || template.options.length < 2) throw new RenderError('PREDICT needs ≥ 2 options');
      if (!opts.forcedX && members.length < 1) throw new RenderError('PREDICT needs a member');
      const x = opts.forcedX ?? members[Math.floor(rng() * members.length)]!;
      return { text: fill(template.text, { X: x.nickname }), options: templateOptions(template.options) };
    }

    case 'TEAM_2V2': {
      if (members.length < 4) throw new RenderError('TEAM_2V2 needs 4 members');
      const [a, b, c, d] = shuffle(members, rng) as [RenderMember, RenderMember, RenderMember, RenderMember];
      return {
        text: fill(template.text, { A: a.nickname, B: b.nickname, C: c.nickname, D: d.nickname }),
        options: [
          { key: 'team1', kind: 'team', members: [a, b] },
          { key: 'team2', kind: 'team', members: [c, d] },
        ],
      };
    }

    case 'TEAMS': {
      if (!template.options || template.options.length !== 2) throw new RenderError('TEAMS needs exactly 2 team options');
      if (members.length < 4) throw new RenderError('TEAMS needs 4 members');
      return { text: template.text, options: [...templateOptions(template.options), ...byName.map(memberOption)] };
    }

    case 'WRITE':
      return { text: template.text, options: [] };

    default:
      throw new RenderError(`Type ${template.type} is not playable yet`);
  }
}

/** TEAMS: splits stored options into the two teams and the members to distribute. */
export function teamsParts(options: StoredOption[]) {
  return {
    teams: options.filter((o) => o.kind === 'option'),
    assignees: options.filter((o): o is Extract<StoredOption, { kind: 'member' }> => o.kind === 'member'),
  };
}

/** TEAMS answers are `<userId>=<teamKey>`, one per member to distribute. */
export const TEAMS_SEPARATOR = '=';

/**
 * Weighted random pick; better-rated questions come up more often (PLAN §5.1).
 * `multiplier` scales single items on top of that (group tone: SPICY ×2 in a SPICY group, PLAN §5.4).
 */
export function pickWeighted<T extends { weight: number; ratingUp: number; ratingDown: number }>(
  items: T[],
  rng: () => number = Math.random,
  multiplier?: (item: T) => number,
): T | undefined {
  if (items.length === 0) return undefined;
  const weights = items.map(
    (t) => Math.max(0.01, t.weight) * ((t.ratingUp + 2) / (t.ratingDown + 2)) * (multiplier ? multiplier(t) : 1),
  );
  const total = weights.reduce((s, w) => s + w, 0);
  let r = rng() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i]!;
    if (r < 0) return items[i];
  }
  return items[items.length - 1];
}
