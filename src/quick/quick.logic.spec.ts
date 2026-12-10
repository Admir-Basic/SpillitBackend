import type { StoredOption } from '../questions/render.js';
import { buildKnowsBest, buildQuickSummary, nicknameTaken, normalizeJoinCode, orderQuickCandidates, quickJoinCode, QUICK_JOIN_CODE_ALPHABET, pickQuickTemplate, quickRenderMembers, quickSlotKey } from './quick.logic.js';

const t = (id: string, weight = 1) => ({ id, weight, ratingUp: 0, ratingDown: 0 });
const seq = (...values: number[]) => {
  let i = 0;
  return () => values[i++ % values.length]!;
};

describe('quick game: question order', () => {
  it('never-played templates come first, then the least recently played', () => {
    const lastPlayed = new Map([
      ['b', new Date('2026-11-20T10:00:00Z')],
      ['a', new Date('2026-11-01T10:00:00Z')],
    ]);
    const order = orderQuickCandidates([t('a'), t('b'), t('c'), t('d')], lastPlayed, seq(0)).map((x) => x.id);
    expect(order.slice(0, 2).sort()).toEqual(['c', 'd']);
    expect(order.slice(2)).toEqual(['a', 'b']);
  });

  it('a fully played pack starts over with the oldest question', () => {
    const lastPlayed = new Map([
      ['a', new Date('2026-11-03T00:00:00Z')],
      ['b', new Date('2026-11-01T00:00:00Z')],
      ['c', new Date('2026-11-02T00:00:00Z')],
    ]);
    expect(pickQuickTemplate([t('a'), t('b'), t('c')], lastPlayed, new Set())?.id).toBe('b');
  });

  it('skips templates already used in this game', () => {
    expect(pickQuickTemplate([t('a'), t('b')], new Map(), new Set(['a']), seq(0.99))?.id).toBe('b');
    expect(pickQuickTemplate([t('a')], new Map(), new Set(['a']))).toBeUndefined();
  });

  it('unplayed ones are drawn by weight', () => {
    // rng 0 → the first by cumulative weight; a heavy template wins most draws.
    const order = orderQuickCandidates([t('light', 0.01), t('heavy', 100)], new Map(), seq(0.5));
    expect(order[0]!.id).toBe('heavy');
  });

  it('slot keys are unique per game and position', () => {
    expect(quickSlotKey('g1', 3)).toBe('QUICK:g1:3');
  });

  it('renders with the players unless the template needs more people', () => {
    const players = [
      { userId: 'u1', nickname: 'A' },
      { userId: 'u2', nickname: 'B' },
    ];
    const all = [...players, { userId: 'u3', nickname: 'C' }];
    expect(quickRenderMembers(2, players, all)).toBe(players);
    expect(quickRenderMembers(3, players, all)).toBe(all);
  });
});

describe('quick game: summary', () => {
  const member = (userId: string, nickname: string): StoredOption => ({ key: userId, kind: 'member', userId, nickname });
  const yesNo: StoredOption[] = [
    { key: 'yes', kind: 'option', emoji: null, label: { en: 'Yes' } },
    { key: 'no', kind: 'option', emoji: null, label: { en: 'No' } },
  ];
  const members = [member('a', 'Ana'), member('b', 'Bo'), member('c', 'Cy')];
  const label = (o: StoredOption) => (o.kind === 'member' ? o.nickname : o.kind === 'option' ? o.label.en! : 'team');

  it('winners, most picked, most in sync and answers per player', () => {
    const s = buildQuickSummary(
      [
        {
          id: 'q1',
          text: 'Who is late?',
          type: 'PICK_ONE',
          isAnonymous: false,
          options: members,
          answers: [
            { userId: 'a', choice: ['b'] },
            { userId: 'b', choice: ['c'] },
            { userId: 'c', choice: ['b'] },
          ],
        },
        {
          id: 'q2',
          text: 'Pizza?',
          type: 'YES_NO',
          isAnonymous: false,
          options: yesNo,
          answers: [
            { userId: 'a', choice: ['yes'] },
            { userId: 'b', choice: ['no'] },
            { userId: 'c', choice: ['yes'] },
          ],
        },
      ],
      ['a', 'b', 'c', 'd'],
      label,
    );
    expect(s.questions[0]).toMatchObject({ winnerUserIds: ['b'], winnerLabels: ['Bo'], totalVotes: 3 });
    expect(s.questions[1]).toMatchObject({ winnerUserIds: [], winnerLabels: ['Yes'] });
    expect(s.mostPicked).toEqual({ userId: 'b', count: 2 });
    expect(s.mostInSync?.matches).toBe(2);
    expect(['a', 'c']).toContain(s.mostInSync?.userId);
    expect(s.answersByPlayer.find((x) => x.userId === 'd')).toEqual({ userId: 'd', answers: 0 });
    expect(s.answersByPlayer[0]!.answers).toBe(2);
  });

  it('anonymous questions give no per-person data', () => {
    const s = buildQuickSummary(
      [
        {
          id: 'q1',
          text: 'Secret?',
          type: 'PICK_ONE',
          isAnonymous: true,
          options: members,
          answers: [
            { userId: 'a', choice: ['b'] },
            { userId: 'b', choice: ['b'] },
            { userId: 'c', choice: ['b'] },
          ],
        },
      ],
      ['a', 'b', 'c'],
      label,
    );
    expect(s.questions[0]).toMatchObject({ winnerUserIds: [], winnerLabels: [], totalVotes: 3, isAnonymous: true });
    expect(s.mostPicked).toBeNull();
    expect(s.mostInSync).toBeNull();
    expect(s.answersByPlayer.every((p) => p.answers === 1)).toBe(true);
  });
});

describe('hot seat: who knows you best', () => {
  const q = (...answers: [string, string][]) => ({ answers: answers.map(([userId, c]) => ({ userId, choice: [c] })) });

  it('counts matches with the target, skips questions the target did not answer, never ranks the target', () => {
    const rows = buildKnowsBest(
      [
        q(['t', 'a'], ['p1', 'a'], ['p2', 'b']),
        q(['t', 'b'], ['p1', 'a'], ['p2', 'b'], ['p3', 'b']),
        // The target did not vote: nobody scores and it is not in `total`.
        q(['p1', 'a'], ['p2', 'a']),
        q(['t', 'c'], ['p2', 'c']),
      ],
      't',
      ['t', 'p1', 'p2', 'p3'],
    );
    expect(rows).toEqual([
      { userId: 'p2', matches: 2, total: 3 },
      { userId: 'p1', matches: 1, total: 3 },
      { userId: 'p3', matches: 1, total: 3 },
    ]);
  });

  it('lists players without a match (0) and voters who are not in the player list', () => {
    const rows = buildKnowsBest([q(['t', 'a'], ['late', 'a'])], 't', ['t', 'p1']);
    expect(rows).toEqual([
      { userId: 'late', matches: 1, total: 1 },
      { userId: 'p1', matches: 0, total: 1 },
    ]);
    expect(buildKnowsBest([], 't', ['t', 'p1'])).toEqual([{ userId: 'p1', matches: 0, total: 0 }]);
  });

  it('multi-select choices must be the same set', () => {
    const rows = buildKnowsBest(
      [{ answers: [{ userId: 't', choice: ['a', 'b'] }, { userId: 'p1', choice: ['b', 'a'] }, { userId: 'p2', choice: ['a'] }] }],
      't',
      ['p1', 'p2'],
    );
    expect(rows.map((r) => r.matches)).toEqual([1, 0]);
  });
});

describe('quick game guests', () => {
  it('join codes use the unambiguous alphabet', () => {
    const code = quickJoinCode(Uint8Array.from([0, 1, 2, 30, 31, 200, 255, 77]));
    expect(code).toHaveLength(8);
    expect(code.split('').every((c) => QUICK_JOIN_CODE_ALPHABET.includes(c))).toBe(true);
    expect(/[01OIL]/.test(QUICK_JOIN_CODE_ALPHABET)).toBe(false);
    expect(normalizeJoinCode(' abcd2345 ')).toBe('ABCD2345');
  });

  it('nicknames are unique case-insensitively', () => {
    expect(nicknameTaken(' sara ', ['Mirza', 'SARA'])).toBe(true);
    expect(nicknameTaken('Sarah', ['Mirza', 'SARA'])).toBe(false);
  });
});
