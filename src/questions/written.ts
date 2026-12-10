import { createHash, createHmac } from 'node:crypto';

/**
 * WRITE questions — "Napiši odgovor" (PLAN §3.14). Pure functions — unit-tested in written.spec.ts.
 *
 * `Answer.choice` of a WRITE question is an object, not a list of option keys:
 *   { text: string, likedAnswerId?: string, removed?: true }
 * - `text`: the written answer ('' once a moderator removed it — the row stays so counts and streaks are unchanged).
 * - `likedAnswerId`: the "best answer" vote of THIS answer's author — the id of another answer of the same question.
 *   One like per member falls out of the storage: the like lives in the liker's own answer row.
 */

export interface WrittenChoice {
  text: string;
  likedAnswerId: string | null;
  removed: boolean;
}

/** null = not a WRITE answer (other question types store a string[]). */
export function parseWritten(choice: unknown): WrittenChoice | null {
  if (!choice || typeof choice !== 'object' || Array.isArray(choice)) return null;
  const c = choice as Record<string, unknown>;
  if (typeof c.text !== 'string') return null;
  return {
    text: c.text,
    likedAnswerId: typeof c.likedAnswerId === 'string' ? c.likedAnswerId : null,
    removed: c.removed === true,
  };
}

/** Trimmed, whitespace runs collapsed to one space; null when empty or longer than `maxLength` characters. */
export function cleanWrittenText(raw: string | null | undefined, maxLength: number): string | null {
  const text = (raw ?? '').replace(/\s+/gu, ' ').trim();
  // Code points, so an emoji counts as one character.
  const length = Array.from(text).length;
  return length >= 1 && length <= maxLength ? text : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Answer ids are UUID v7: their first 48 bits are the creation time, which on an anonymous question would tell who
 * wrote what. The API therefore only ever shows a masked id: the timestamp bits XOR a keyed hash of the random bits.
 * The result is still a valid UUID and the function is its own inverse (mask(mask(id)) === id).
 */
export function maskAnswerId(id: string, secret: string): string {
  if (!UUID.test(id)) return id;
  const hex = id.replace(/-/g, '').toLowerCase();
  const rest = hex.slice(12);
  const pad = createHmac('sha256', secret).update(`answer-id:${rest}`).digest('hex').slice(0, 12);
  let head = '';
  for (let i = 0; i < 12; i++) head += (parseInt(hex[i]!, 16) ^ parseInt(pad[i]!, 16)).toString(16);
  const out = head + rest;
  return `${out.slice(0, 8)}-${out.slice(8, 12)}-${out.slice(12, 16)}-${out.slice(16, 20)}-${out.slice(20)}`;
}

export interface WrittenRow {
  id: string;
  userId: string;
  choice: unknown;
  createdAt: Date;
}

export interface WrittenAnswerView {
  /** Public (masked) id. */
  id: string;
  /** null once removed by a moderator. */
  text: string | null;
  /** null on an anonymous question. */
  authorId: string | null;
  likes: number;
  likedByMe: boolean;
  isMine: boolean;
  /** Most likes (ties included, at least one like) — only once the question is closed. */
  isBest: boolean;
  removed: boolean;
  /** null on an anonymous question. */
  createdAt: Date | null;
}

/** Like counts per answer id. Likes of removed answers, self-likes and likes of unknown answers are ignored. */
export function countLikes(rows: WrittenRow[]): Map<string, number> {
  const parsed = new Map(rows.map((r) => [r.id, { userId: r.userId, c: parseWritten(r.choice) }]));
  const likes = new Map<string, number>();
  for (const r of rows) {
    const target = parseWritten(r.choice)?.likedAnswerId;
    const t = target ? parsed.get(target) : undefined;
    if (!target || !t?.c || t.c.removed || t.userId === r.userId) continue;
    likes.set(target, (likes.get(target) ?? 0) + 1);
  }
  return likes;
}

/**
 * The list of written answers as one member may see it. The caller decides WHETHER the viewer may see answers at all
 * (answered or closed); this applies anonymity:
 * - anonymous: no author, no createdAt, and the order is a hash of the public id (stable, unrelated to time);
 * - `onlyMine` (anonymous question below the minimum number of answers): just the viewer's own answer.
 * Non-anonymous answers are ordered oldest first.
 */
export function buildWrittenAnswers(
  rows: WrittenRow[],
  opts: { viewerId: string; isAnonymous: boolean; closed: boolean; onlyMine: boolean; publicId: (id: string) => string },
): WrittenAnswerView[] {
  const likes = countLikes(rows);
  const top = opts.closed ? Math.max(0, ...likes.values()) : 0;
  const myLike = parseWritten(rows.find((r) => r.userId === opts.viewerId)?.choice)?.likedAnswerId ?? null;

  const list = rows.flatMap((r): (WrittenAnswerView & { sort: string | number })[] => {
    const c = parseWritten(r.choice);
    if (!c) return [];
    const isMine = r.userId === opts.viewerId;
    if (opts.onlyMine && !isMine) return [];
    const id = opts.publicId(r.id);
    const n = c.removed ? 0 : (likes.get(r.id) ?? 0);
    return [
      {
        id,
        text: c.removed ? null : c.text,
        authorId: opts.isAnonymous ? null : r.userId,
        likes: n,
        likedByMe: !c.removed && myLike === r.id,
        isMine,
        isBest: top > 0 && n === top,
        removed: c.removed,
        createdAt: opts.isAnonymous ? null : r.createdAt,
        sort: opts.isAnonymous ? createHash('sha256').update(id).digest('hex') : r.createdAt.getTime(),
      },
    ];
  });
  list.sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : a.id < b.id ? -1 : 1));
  return list.map(({ sort: _sort, ...rest }) => rest);
}
