import { questionIssues } from '../admin/content/question-rules.js';
import { questionOutcome } from '../awards/awards.stats.js';
import { scorePredictions } from './predictions.js';
import { PLAYABLE_TYPES, QUICK_PLAYABLE_TYPES, renderQuestion } from './render.js';
import { tally } from './results.js';
import { buildWrittenAnswers, cleanWrittenText, countLikes, maskAnswerId, parseWritten, type WrittenRow } from './written.js';

const SECRET = 'test-secret';
// UUID v7 ids: the first 48 bits are the creation time.
const ID = {
  ana: '0193a5f0-0001-7aaa-8aaa-aaaaaaaaaaaa',
  bojan: '0193a5f0-0002-7bbb-8bbb-bbbbbbbbbbbb',
  cana: '0193a5f0-0003-7ccc-8ccc-cccccccccccc',
  dino: '0193a5f0-0004-7ddd-8ddd-dddddddddddd',
};
const at = (sec: number) => new Date(Date.UTC(2026, 11, 10, 9, 0, sec));
const row = (who: keyof typeof ID, sec: number, choice: unknown): WrittenRow => ({ id: ID[who], userId: who, choice, createdAt: at(sec) });
const view = (rows: WrittenRow[], viewerId: string, over: Partial<Parameters<typeof buildWrittenAnswers>[1]> = {}) =>
  buildWrittenAnswers(rows, { viewerId, isAnonymous: false, closed: false, onlyMine: false, publicId: (id) => id, ...over });

describe('parseWritten / cleanWrittenText', () => {
  it('reads { text, likedAnswerId, removed } and rejects option-key answers', () => {
    expect(parseWritten({ text: 'hi' })).toEqual({ text: 'hi', likedAnswerId: null, removed: false });
    expect(parseWritten({ text: '', removed: true, likedAnswerId: 'x' })).toEqual({ text: '', likedAnswerId: 'x', removed: true });
    expect(parseWritten(['yes'])).toBeNull();
    expect(parseWritten(null)).toBeNull();
    expect(parseWritten({ likedAnswerId: 'x' })).toBeNull();
  });

  it('trims, collapses whitespace and enforces 1..max characters (emoji = one character)', () => {
    expect(cleanWrittenText('  two \n\n words  ', 140)).toBe('two words');
    expect(cleanWrittenText('   ', 140)).toBeNull();
    expect(cleanWrittenText(undefined, 140)).toBeNull();
    expect(cleanWrittenText('abcde', 5)).toBe('abcde');
    expect(cleanWrittenText('abcdef', 5)).toBeNull();
    expect(cleanWrittenText('😀😀😀', 3)).toBe('😀😀😀');
  });
});

describe('maskAnswerId', () => {
  it('hides the timestamp bits, stays a UUID v7 and is its own inverse', () => {
    const masked = maskAnswerId(ID.ana, SECRET);
    expect(masked).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(masked.slice(0, 13)).not.toBe(ID.ana.slice(0, 13));
    expect(masked.slice(14)).toBe(ID.ana.slice(14));
    expect(maskAnswerId(masked, SECRET)).toBe(ID.ana);
    expect(maskAnswerId(ID.ana, 'other-secret')).not.toBe(masked);
  });

  it('answers written in the same millisecond do not share a masked prefix; junk passes through', () => {
    const twin = `${ID.ana.slice(0, 13)}-7fff-8fff-ffffffffffff`;
    expect(maskAnswerId(twin, SECRET).slice(0, 13)).not.toBe(maskAnswerId(ID.ana, SECRET).slice(0, 13));
    expect(maskAnswerId('not-a-uuid', SECRET)).toBe('not-a-uuid');
  });
});

describe('countLikes / buildWrittenAnswers', () => {
  const rows = [
    row('ana', 1, { text: 'first', likedAnswerId: ID.bojan }),
    row('bojan', 2, { text: 'second', likedAnswerId: ID.ana }),
    row('cana', 3, { text: 'third', likedAnswerId: ID.bojan }),
    row('dino', 4, { text: 'fourth' }),
  ];

  it('counts one like per liker; self-likes, unknown targets and removed answers do not count', () => {
    expect(Object.fromEntries(countLikes(rows))).toEqual({ [ID.bojan]: 2, [ID.ana]: 1 });
    const odd = [
      row('ana', 1, { text: 'a', likedAnswerId: ID.ana }),
      row('bojan', 2, { text: '', removed: true }),
      row('cana', 3, { text: 'c', likedAnswerId: ID.bojan }),
      row('dino', 4, { text: 'd', likedAnswerId: 'gone' }),
    ];
    expect(countLikes(odd).size).toBe(0);
  });

  it('named question: authors, oldest first, my like and my answer flagged; no best answer while open', () => {
    const list = view(rows, 'ana');
    expect(list.map((a) => a.text)).toEqual(['first', 'second', 'third', 'fourth']);
    expect(list.map((a) => a.authorId)).toEqual(['ana', 'bojan', 'cana', 'dino']);
    expect(list.map((a) => a.likes)).toEqual([1, 2, 0, 0]);
    expect(list.map((a) => a.likedByMe)).toEqual([false, true, false, false]);
    expect(list.map((a) => a.isMine)).toEqual([true, false, false, false]);
    expect(list.every((a) => !a.isBest && a.createdAt !== null)).toBe(true);
  });

  it('closed: the answer(s) with most likes are best — ties included, never with zero likes', () => {
    expect(view(rows, 'dino', { closed: true }).map((a) => a.isBest)).toEqual([false, true, false, false]);
    const tie = [row('ana', 1, { text: 'a', likedAnswerId: ID.bojan }), row('bojan', 2, { text: 'b', likedAnswerId: ID.ana })];
    expect(view(tie, 'ana', { closed: true }).map((a) => a.isBest)).toEqual([true, true]);
    const none = [row('ana', 1, { text: 'a' }), row('bojan', 2, { text: 'b' })];
    expect(view(none, 'ana', { closed: true }).some((a) => a.isBest)).toBe(false);
  });

  it('anonymous: no author, no time, and the same time-independent order for every viewer', () => {
    const publicId = (id: string) => maskAnswerId(id, SECRET);
    const forAna = view(rows, 'ana', { isAnonymous: true, publicId });
    const forDino = view(rows, 'dino', { isAnonymous: true, publicId });
    expect(forAna.every((a) => a.authorId === null && a.createdAt === null)).toBe(true);
    expect(forAna.map((a) => a.id)).toEqual(forDino.map((a) => a.id));
    expect(forAna.map((a) => a.id)).not.toContain(ID.ana);
    // Reversing the creation times must not change the order.
    const reversed = rows.map((r, i) => ({ ...r, createdAt: at(100 - i) }));
    expect(view(reversed, 'ana', { isAnonymous: true, publicId }).map((a) => a.id)).toEqual(forAna.map((a) => a.id));
    expect(forAna.find((a) => a.isMine)?.text).toBe('first');
  });

  it('onlyMine (anonymous, too few answers): just my own answer', () => {
    expect(view(rows, 'cana', { isAnonymous: true, onlyMine: true }).map((a) => a.text)).toEqual(['third']);
    expect(view(rows, 'nobody', { isAnonymous: true, onlyMine: true })).toEqual([]);
  });

  it('removed answer: no text, no likes, never best, and the like on it is not shown', () => {
    const removed = [row('ana', 1, { text: 'a', likedAnswerId: ID.bojan }), row('bojan', 2, { text: '', removed: true, likedAnswerId: ID.ana })];
    const [a, b] = view(removed, 'ana', { closed: true });
    expect(b).toMatchObject({ text: null, removed: true, likes: 0, likedByMe: false, isBest: false });
    // The removed answer's author keeps their own vote.
    expect(a).toMatchObject({ text: 'a', likes: 1, isBest: true });
  });
});

describe('WRITE in the rest of the pipeline', () => {
  it('renders without options and needs no members', () => {
    expect(renderQuestion({ type: 'WRITE', text: { en: 'Describe us' }, options: null }, [])).toEqual({ text: { en: 'Describe us' }, options: [] });
    expect(PLAYABLE_TYPES).toContain('WRITE');
    expect(QUICK_PLAYABLE_TYPES).not.toContain('WRITE');
  });

  it('admin rules: no options, no placeholders', () => {
    expect(questionIssues({ type: 'WRITE', text: { en: 'Describe us' } })).toEqual([]);
    expect(questionIssues({ type: 'WRITE', text: { en: 'Describe us' }, options: [{ key: 'a' }] })).toHaveLength(1);
    expect(questionIssues({ type: 'WRITE', text: { en: 'Describe {X}' } })).toHaveLength(1);
  });

  it('aggregators see no winners: tally, awards outcome and predictions', () => {
    const answers = [
      { id: 'a1', userId: 'ana', choice: [], prediction: null },
      { id: 'a2', userId: 'bojan', choice: [], prediction: null },
    ];
    expect(tally([], answers, { isAnonymous: false, anonymousMinVotes: 3 })).toEqual({ totalVotes: 2, hidden: false, options: [], winnerKeys: [] });
    const outcome = questionOutcome({ type: 'WRITE', isAnonymous: false, options: [], answers });
    expect(outcome.winnerKeys).toEqual([]);
    expect(outcome.inSyncUserIds).toEqual([]);
    expect(scorePredictions({ type: 'WRITE', isAnonymous: false, options: [] }, answers, 3).void).toBe(true);
  });
});
