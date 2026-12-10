import type { QuestionType } from '../generated/prisma/enums.js';
import { pickWeighted, type RenderMember, type StoredOption } from '../questions/render.js';
import { tally } from '../questions/results.js';

/**
 * Quick game (PLAN §3.7) — pure helpers, unit-tested in quick.logic.spec.ts.
 */

/** GroupQuestion.slotKey of the n-th (1-based) question of a quick game; unique per group-local day. */
export const quickSlotKey = (gameId: string, n: number) => `QUICK:${gameId}:${n}`;

/** Round sizes the admin can pick. */
export const QUICK_QUESTION_COUNTS = [5, 10, 15] as const;
/** Players needed to start. */
export const QUICK_MIN_PLAYERS = 2;
/** Stale games (worker): a lobby without activity is cancelled, a running game without activity is finished. */
export const QUICK_LOBBY_TTL_MS = 30 * 60_000;
export const QUICK_IDLE_TTL_MS = 2 * 3_600_000;

interface Weighted {
  id: string;
  weight: number;
  ratingUp: number;
  ratingDown: number;
}

/**
 * Order in which a round draws templates: ones the group never played first (weighted random, better-rated more
 * likely first), then the least recently played — so a fully played pack naturally starts over.
 */
export function orderQuickCandidates<T extends Weighted>(
  templates: T[],
  lastPlayed: ReadonlyMap<string, Date>,
  rng: () => number = Math.random,
): T[] {
  const fresh = templates.filter((t) => !lastPlayed.has(t.id));
  const ordered: T[] = [];
  const pool = [...fresh];
  while (pool.length) {
    const next = pickWeighted(pool, rng)!;
    ordered.push(next);
    pool.splice(pool.indexOf(next), 1);
  }
  const played = templates
    .filter((t) => lastPlayed.has(t.id))
    .sort((a, b) => lastPlayed.get(a.id)!.getTime() - lastPlayed.get(b.id)!.getTime());
  return [...ordered, ...played];
}

/** Next template for a round: the first candidate not yet used in this game. */
export function pickQuickTemplate<T extends Weighted>(
  templates: T[],
  lastPlayed: ReadonlyMap<string, Date>,
  usedInGame: ReadonlySet<string>,
  rng: () => number = Math.random,
): T | undefined {
  return orderQuickCandidates(
    templates.filter((t) => !usedInGame.has(t.id)),
    lastPlayed,
    rng,
  )[0];
}

/**
 * Who a quick question is about: the players in the room when there are enough of them for the template,
 * otherwise every active member of the group (absent friends can still be picked).
 */
export function quickRenderMembers(minMembers: number, players: RenderMember[], groupMembers: RenderMember[]): RenderMember[] {
  return players.length >= Math.max(minMembers, 2) ? players : groupMembers;
}

export interface SummaryQuestionInput {
  id: string;
  text: string;
  type: QuestionType;
  isAnonymous: boolean;
  options: StoredOption[];
  answers: { userId: string; choice: string[] }[];
}

export interface QuickSummaryData {
  questions: {
    questionId: string;
    text: string;
    type: QuestionType;
    isAnonymous: boolean;
    totalVotes: number;
    /** Members who won (member options / TEAM_2V2 pairs). Empty for anonymous questions. */
    winnerUserIds: string[];
    /** Labels of the winning options (nicknames for member options). Empty for anonymous questions. */
    winnerLabels: string[];
  }[];
  /** Member who received the most votes on member questions (non-anonymous only). */
  mostPicked: { userId: string; count: number } | null;
  /** Player who voted for the eventual winner most often (non-anonymous only). */
  mostInSync: { userId: string; matches: number } | null;
  /** Answers per player (every player, 0 included), most first. */
  answersByPlayer: { userId: string; answers: number }[];
}

const MEMBER_PICK_TYPES: readonly QuestionType[] = ['PICK_ONE', 'PICK_MANY', 'ROLE', 'DUEL_1V1'];

function top<K>(counts: Map<K, number>, order: K[]): { key: K; count: number } | null {
  let best: { key: K; count: number } | null = null;
  for (const key of order) {
    const count = counts.get(key) ?? 0;
    if (count > 0 && (!best || count > best.count)) best = { key, count };
  }
  return best;
}

/**
 * End-of-round summary. Anonymous questions never contribute per-person data (no winners, not in mostPicked /
 * mostInSync); only answer counts per player, which the "not answered yet" list already shows during voting.
 */
export function buildQuickSummary(
  questions: SummaryQuestionInput[],
  playerIds: string[],
  labelOf: (o: StoredOption) => string,
): QuickSummaryData {
  const picked = new Map<string, number>();
  const inSync = new Map<string, number>();
  const answered = new Map<string, number>(playerIds.map((id) => [id, 0]));
  const seen: string[] = [...playerIds];
  const remember = (id: string) => {
    if (!seen.includes(id)) seen.push(id);
  };

  const out: QuickSummaryData['questions'] = questions.map((q) => {
    for (const a of q.answers) {
      answered.set(a.userId, (answered.get(a.userId) ?? 0) + 1);
      remember(a.userId);
    }
    const base = { questionId: q.id, text: q.text, type: q.type, isAnonymous: q.isAnonymous, totalVotes: q.answers.length };
    if (q.isAnonymous || q.type === 'TEAMS' || q.type === 'WRITE') return { ...base, winnerUserIds: [], winnerLabels: [] };

    const t = tally(q.options, q.answers, { isAnonymous: false, anonymousMinVotes: 0 });
    const winners = q.options.filter((o) => t.winnerKeys.includes(o.key));
    const winnerUserIds = winners.flatMap((o) =>
      o.kind === 'member' ? [o.userId] : o.kind === 'team' ? o.members.map((m) => m.userId) : [],
    );

    if (MEMBER_PICK_TYPES.includes(q.type)) {
      for (const row of t.options) {
        const o = q.options.find((x) => x.key === row.key);
        if (o?.kind === 'member' && row.votes > 0) {
          picked.set(o.userId, (picked.get(o.userId) ?? 0) + row.votes);
          remember(o.userId);
        }
      }
    }
    if (t.winnerKeys.length) {
      const win = new Set(t.winnerKeys);
      for (const a of q.answers) {
        if (a.choice.some((c) => win.has(c))) inSync.set(a.userId, (inSync.get(a.userId) ?? 0) + 1);
      }
    }
    return { ...base, winnerUserIds, winnerLabels: winners.map(labelOf) };
  });

  const mp = top(picked, seen);
  const ms = top(inSync, seen);
  return {
    questions: out,
    mostPicked: mp ? { userId: mp.key, count: mp.count } : null,
    mostInSync: ms ? { userId: ms.key, matches: ms.count } : null,
    answersByPlayer: [...answered.entries()]
      .map(([userId, answers]) => ({ userId, answers }))
      .sort((a, b) => b.answers - a.answers || seen.indexOf(a.userId) - seen.indexOf(b.userId)),
  };
}

// ───────────── Hot seat (PLAN §3.8) ─────────────

/** PREDICT templates a source needs to be playable as a hot seat round. */
export const HOT_SEAT_MIN_QUESTIONS = 5;

export interface KnowsBestRow {
  userId: string;
  /** Questions on which this player chose the same as the target. */
  matches: number;
  /** Questions the target answered (the only ones that count). */
  total: number;
}

const sameChoice = (a: string[], b: string[]) => a.length === b.length && a.every((c) => b.includes(c));

/**
 * "Who knows you best": per player (never the target) on how many questions they chose what the target chose.
 * Questions the target did not answer are not counted. Best first; ties keep the player order.
 */
export function buildKnowsBest(
  questions: Pick<SummaryQuestionInput, 'answers'>[],
  targetUserId: string,
  playerIds: string[],
): KnowsBestRow[] {
  const order = playerIds.filter((id) => id !== targetUserId);
  const matches = new Map<string, number>(order.map((id) => [id, 0]));
  let total = 0;
  for (const q of questions) {
    const target = q.answers.find((a) => a.userId === targetUserId);
    if (!target) continue;
    total++;
    for (const a of q.answers) {
      if (a.userId === targetUserId) continue;
      if (!matches.has(a.userId)) {
        matches.set(a.userId, 0);
        order.push(a.userId);
      }
      if (sameChoice(a.choice, target.choice)) matches.set(a.userId, matches.get(a.userId)! + 1);
    }
  }
  return order
    .map((userId) => ({ userId, matches: matches.get(userId) ?? 0, total }))
    .sort((a, b) => b.matches - a.matches || order.indexOf(a.userId) - order.indexOf(b.userId));
}

// ───────────── Guests (PLAN §3.12) ─────────────

/** Join codes: no 0/O, 1/I/L — easy to read off a screen and to type. */
export const QUICK_JOIN_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const QUICK_JOIN_CODE_LENGTH = 8;

/** `bytes` = QUICK_JOIN_CODE_LENGTH random bytes (the caller brings the randomness). */
export function quickJoinCode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < QUICK_JOIN_CODE_LENGTH; i++) out += QUICK_JOIN_CODE_ALPHABET[bytes[i]! % QUICK_JOIN_CODE_ALPHABET.length];
  return out;
}

/** Codes are shown upper-case; accept what people type. */
export const normalizeJoinCode = (code: string) => code.trim().toUpperCase();

/** Nicknames are compared case-insensitively, ignoring surrounding spaces. */
export const nicknameKey = (nickname: string) => nickname.trim().toLocaleLowerCase();

/** Is `nickname` already used by someone in the game / group? */
export function nicknameTaken(nickname: string, taken: Iterable<string>): boolean {
  const key = nicknameKey(nickname);
  for (const t of taken) if (nicknameKey(t) === key) return true;
  return false;
}
