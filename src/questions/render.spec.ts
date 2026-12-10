import { pickWeighted, renderQuestion, RenderError, teamsParts } from './render.js';
import { tally, tallyTeams } from './results.js';

const members = [
  { userId: 'u1', nickname: 'Sara' },
  { userId: 'u2', nickname: 'Mirza' },
  { userId: 'u3', nickname: 'Lejla' },
];

describe('renderQuestion', () => {
  it('PICK_ONE lists every member, sorted by nickname', () => {
    const r = renderQuestion({ type: 'PICK_ONE', text: { en: 'Who?' }, options: null }, members);
    expect(r.options.map((o) => o.key)).toEqual(['u3', 'u2', 'u1']);
    expect(r.options[0]).toMatchObject({ kind: 'member', nickname: 'Lejla' });
  });

  it('DUEL_1V1 fills {A} and {B} with two different members', () => {
    const r = renderQuestion(
      { type: 'DUEL_1V1', text: { en: '{A} vs {B}?', bs: '{A} protiv {B}?' }, options: null },
      members,
      () => 0.1,
    );
    expect(r.options).toHaveLength(2);
    const [a, b] = r.options.map((o) => (o.kind === 'member' ? o.nickname : ''));
    expect(a).not.toBe(b);
    expect(r.text.en).toBe(`${a} vs ${b}?`);
    expect(r.text.bs).toBe(`${a} protiv ${b}?`);
  });

  it('PREDICT fills {X} and keeps template options', () => {
    const r = renderQuestion(
      {
        type: 'PREDICT',
        text: { en: '{X} finds money' },
        options: [
          { key: 'keep', label: { en: 'Keeps it' } },
          { key: 'give', label: { en: 'Gives it back' } },
        ],
      },
      members,
      () => 0,
    );
    expect(r.text.en).toBe('Sara finds money');
    expect(r.options.map((o) => o.key)).toEqual(['keep', 'give']);
  });

  it('PREDICT with a forced member always uses them for {X} (hot seat), whatever the rng says', () => {
    const template = {
      type: 'PREDICT' as const,
      text: { en: '{X} finds money', bs: '{X} nađe novac' },
      options: [
        { key: 'keep', label: { en: 'Keeps it' } },
        { key: 'give', label: { en: 'Gives it back' } },
      ],
    };
    const target = members[members.length - 1]!;
    for (const rng of [() => 0, () => 0.5, () => 0.99]) {
      const r = renderQuestion(template, members, rng, { forcedX: target });
      expect(r.text.en).toBe(`${target.nickname} finds money`);
      expect(r.text.bs).toBe(`${target.nickname} nađe novac`);
    }
    // The forced member does not have to be among the render members (e.g. not enough players joined yet).
    const outsider = { userId: 'zz', nickname: 'Zed' };
    expect(renderQuestion(template, [], () => 0, { forcedX: outsider }).text.en).toBe('Zed finds money');
  });

  it('YES_NO falls back to default options', () => {
    const r = renderQuestion({ type: 'YES_NO', text: { en: 'Ever?' }, options: null }, members);
    expect(r.options.map((o) => o.key)).toEqual(['yes', 'no']);
  });

  it('rejects types that are not playable yet', () => {
    expect(() => renderQuestion({ type: 'CUSTOM', text: { en: 'x' }, options: null }, members)).toThrow(RenderError);
  });
});

describe('pickWeighted', () => {
  it('returns undefined for an empty pool and respects weights', () => {
    expect(pickWeighted([])).toBeUndefined();
    const items = [
      { id: 'a', weight: 1, ratingUp: 0, ratingDown: 0 },
      { id: 'b', weight: 3, ratingUp: 0, ratingDown: 0 },
    ];
    expect(pickWeighted(items, () => 0.2)?.id).toBe('a');
    expect(pickWeighted(items, () => 0.5)?.id).toBe('b');
  });
});

describe('tally', () => {
  const options = renderQuestion({ type: 'PICK_ONE', text: { en: 'Who?' }, options: null }, members).options;

  it('counts votes, sorts descending and marks winners', () => {
    const t = tally(
      options,
      [
        { userId: 'u1', choice: ['u2'] },
        { userId: 'u2', choice: ['u3'] },
        { userId: 'u3', choice: ['u2'] },
      ],
      { isAnonymous: false, anonymousMinVotes: 3 },
    );
    expect(t.totalVotes).toBe(3);
    expect(t.options[0]).toMatchObject({ key: 'u2', votes: 2, percent: 67, voterIds: ['u1', 'u3'] });
    expect(t.winnerKeys).toEqual(['u2']);
  });

  it('hides anonymous results below the minimum and never exposes voters', () => {
    const yesNo = renderQuestion({ type: 'YES_NO', text: { en: '?' }, options: null }, members).options;
    const two = [
      { userId: 'u1', choice: ['yes'] },
      { userId: 'u2', choice: ['no'] },
    ];
    expect(tally(yesNo, two, { isAnonymous: true, anonymousMinVotes: 3 })).toMatchObject({ hidden: true, options: [] });

    const three = [...two, { userId: 'u3', choice: ['yes'] }];
    const t = tally(yesNo, three, { isAnonymous: true, anonymousMinVotes: 3 });
    expect(t.hidden).toBe(false);
    expect(t.options.every((o) => o.voterIds.length === 0)).toBe(true);
    expect(t.winnerKeys).toEqual(['yes']);
  });
});

describe('team types', () => {
  const four = [...members, { userId: 'u4', nickname: 'Dino' }];

  it('TEAM_2V2 builds two disjoint pairs', () => {
    const r = renderQuestion({ type: 'TEAM_2V2', text: { en: 'Which duo?' }, options: null }, four, () => 0.3);
    expect(r.options).toHaveLength(2);
    const ids = r.options.flatMap((o) => (o.kind === 'team' ? o.members.map((m) => m.userId) : []));
    expect(new Set(ids).size).toBe(4);
  });

  it('TEAMS keeps 2 teams + every member as assignee, and tallies the majority placement', () => {
    const r = renderQuestion(
      {
        type: 'TEAMS',
        text: { en: 'Survivors vs zombies' },
        options: [
          { key: 'a', label: { en: 'Survivors' } },
          { key: 'b', label: { en: 'Zombies' } },
        ],
      },
      four,
    );
    const { teams, assignees } = teamsParts(r.options);
    expect(teams.map((t) => t.key)).toEqual(['a', 'b']);
    expect(assignees).toHaveLength(4);

    const t = tallyTeams(
      ['a', 'b'],
      ['u1', 'u2'],
      [
        { userId: 'u1', assignment: new Map([['u1', 'a'], ['u2', 'b']]) },
        { userId: 'u2', assignment: new Map([['u1', 'a'], ['u2', 'a']]) },
        { userId: 'u3', assignment: new Map([['u1', 'b'], ['u2', 'b']]) },
      ],
    );
    expect(t.split).toEqual([
      { userId: 'u1', teamKey: 'a', percent: 67 },
      { userId: 'u2', teamKey: 'b', percent: 67 },
    ]);
    expect(t.options.map((o) => o.votes)).toEqual([1, 1]);
  });
});
