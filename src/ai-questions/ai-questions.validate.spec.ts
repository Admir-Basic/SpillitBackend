import { hasBannedWord, mentionsNickname, validateAiQuestions, type ValidateContext } from './ai-questions.validate.js';

const ctx = (over: Partial<ValidateContext> = {}): ValidateContext => ({
  count: 5,
  maxLength: 120,
  bannedWords: ['idiot', 'bad phrase'],
  nicknames: ['Ana', 'Mirza'],
  ...over,
});
const q = (type: string, text: string, options: string[] = []) => ({ type, text, options });
const run = (questions: unknown[], over: Partial<ValidateContext> = {}) => validateAiQuestions({ questions }, ctx(over));

describe('validateAiQuestions', () => {
  it('keeps valid questions of every allowed type and numbers their keys', () => {
    const out = run([
      q('PICK_ONE', 'Ko bi od nas prvi zaspao na žurci?'),
      q('YES_NO', 'Bismo li preživjeli sedmicu bez telefona?'),
      q('OPTIONS', 'Gdje idemo na ljeto?', ['More', 'Planina', 'Nigdje']),
      q('WOULD_YOU_RATHER', 'Šta bismo radije?', ['Kampovanje', 'Hotel']),
      q('WRITE', 'Opiši našu ekipu jednom riječju.'),
    ]);
    expect(out.map((o) => o.key)).toEqual(['q1', 'q2', 'q3', 'q4', 'q5']);
    expect(out.map((o) => o.type)).toEqual(['PICK_ONE', 'YES_NO', 'OPTIONS', 'WOULD_YOU_RATHER', 'WRITE']);
    expect(out[2]!.options).toEqual(['More', 'Planina', 'Nigdje']);
    expect(out[0]!.options).toBeUndefined();
  });

  it('drops types the feature does not allow and malformed items', () => {
    const out = run([
      q('PREDICT', 'What would {X} pick?', ['a', 'b']),
      q('DUEL_1V1', '{A} or {B}?'),
      q('TEAMS', 'Split us up', ['a', 'b']),
      { type: 'YES_NO' },
      'not an object',
      null,
      q('YES_NO', 'Is this one fine at least?'),
    ]);
    expect(out.map((o) => o.text)).toEqual(['Is this one fine at least?']);
    expect(validateAiQuestions(null, ctx())).toEqual([]);
    expect(validateAiQuestions({ questions: 'nope' }, ctx())).toEqual([]);
  });

  it('enforces length, option counts and placeholders', () => {
    const out = run([
      q('YES_NO', 'x'.repeat(121)),
      q('YES_NO', 'Hm?'),
      q('OPTIONS', 'Only one option here?', ['One']),
      q('OPTIONS', 'Five options here?', ['1', '2', '3', '4', '5']),
      q('WOULD_YOU_RATHER', 'Three is a crowd?', ['a', 'b', 'c']),
      q('OPTIONS', 'Too long an option?', ['ok', 'y'.repeat(41)]),
      q('OPTIONS', 'Same option twice?', ['Pizza', 'pizza!']),
      q('PICK_ONE', 'Who is most like {X}?'),
      q('WRITE', 'What would <b>we</b> do?'),
    ]);
    expect(out).toEqual([]);
    expect(run([q('YES_NO', 'x'.repeat(120))])).toHaveLength(1);
  });

  it('ignores options on PICK_ONE / YES_NO / WRITE instead of failing them', () => {
    const out = run([q('PICK_ONE', 'Who of us snores the loudest?', ['Ana', 'Mirza']), q('YES_NO', 'Do we plan too much?', ['Yes', 'No'])]);
    expect(out).toHaveLength(2);
    expect(out.every((o) => o.options === undefined)).toBe(true);
  });

  it('a PICK_ONE never names a member (whole-word match)', () => {
    const out = run([
      q('PICK_ONE', 'Who of us is most like Ana?'),
      q('PICK_ONE', 'Ko bi od nas pojeo najviše banana?'),
      q('PICK_ONE', 'Who would beat MIRZA at chess?'),
    ]);
    expect(out.map((o) => o.text)).toEqual(['Ko bi od nas pojeo najviše banana?']);
    expect(mentionsNickname('banana', ['Ana'])).toBe(false);
    expect(mentionsNickname('Is Big Joe here?', ['big joe'])).toBe(true);
  });

  it('drops banned words in the text or the options', () => {
    const out = run([
      q('YES_NO', 'Are we all a bit of an IDIOT sometimes?'),
      q('OPTIONS', 'Pick the nicer one?', ['fine', 'a Bad Phrase here']),
      q('YES_NO', 'Is idiotic a word we overuse?'),
    ]);
    expect(out.map((o) => o.text)).toEqual(['Is idiotic a word we overuse?']);
    expect(hasBannedWord(['hello'], [])).toBe(false);
  });

  it('dedupes ignoring case and punctuation, and keeps at most `count`', () => {
    const out = run([
      q('YES_NO', 'Do we travel enough?'),
      q('YES_NO', 'do we travel enough'),
      q('WRITE', 'Do we travel enough?!'),
      q('YES_NO', 'Second question here?'),
      q('YES_NO', 'Third question here?'),
      q('YES_NO', 'Fourth question here?'),
    ], { count: 3 });
    expect(out.map((o) => o.text)).toEqual(['Do we travel enough?', 'Second question here?', 'Third question here?']);
  });
});
