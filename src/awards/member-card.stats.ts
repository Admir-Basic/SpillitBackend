import type { I18nText } from '../common/i18n.js';
import type { QuestionType } from '../generated/prisma/enums.js';
import type { StoredOption } from '../questions/render.js';
import { questionOutcome } from './awards.stats.js';

/**
 * Member card (PLAN §3.11): per-member numbers and titles from the group's whole history. Pure — unit-tested in
 * member-card.stats.spec.ts. The caller passes only CLOSED, non-quick questions; anonymous ones are ignored here too.
 */

export const TITLE_KEYS = ['star', 'oracle', 'loyal', 'inSync', 'chatterbox', 'photographer', 'weeklyChamp'] as const;
export type TitleKey = (typeof TITLE_KEYS)[number];

/** Minimum data before a title is handed out at all. */
export const STAR_MIN_VOTES = 3;
export const ORACLE_MIN_PREDICTIONS = 5;
export const LOYAL_MIN_STREAK = 7;
export const IN_SYNC_MIN_MATCHES = 3;
export const CHATTERBOX_MIN_MESSAGES = 3;
/** Photo challenges are weekly, so two wins already take a while. */
export const PHOTOGRAPHER_MIN_WINS = 2;
export const WEEKLY_CHAMP_MIN_AWARDS = 3;
export const TOP_WINS = 5;

export interface CardQuestionInput {
  id: string;
  forDate: Date;
  type: QuestionType;
  isAnonymous: boolean;
  options: StoredOption[];
  renderedText: I18nText;
  answers: { userId: string; choice: string[]; predictionCorrect: boolean | null }[];
}

export interface CardMemberInput {
  userId: string;
  joinedAt: Date;
  leftAt: Date | null;
  streak: number;
  bestStreak: number;
}

export interface MemberCardInput {
  questions: CardQuestionInput[];
  members: CardMemberInput[];
  /** Chat messages per author (non-anonymous, closed questions). */
  messages: Map<string, number>;
  /** Weekly awards won, all weeks. */
  weeklyAwards: Map<string, number>;
  photoWins: Map<string, number>;
}

export interface MemberStats {
  votesReceived: number;
  /** Questions where this member was #1 (ties included). */
  wins: number;
  answers: number;
  predictionHits: number;
  /** Scored predictions (void ones don't count). */
  predictionTotal: number;
  streak: number;
  bestStreak: number;
  weeklyAwards: number;
  photoWins: number;
  /** Times this member voted for a winner — title only, not shown as a number. */
  inSync: number;
  messages: number;
}

export interface TopWin {
  questionId: string;
  forDate: string;
  renderedText: I18nText;
  /** Share of voters who picked this member, 0–100. */
  percent: number;
  votes: number;
}

const empty = (): MemberStats => ({
  votesReceived: 0,
  wins: 0,
  answers: 0,
  predictionHits: 0,
  predictionTotal: 0,
  streak: 0,
  bestStreak: 0,
  weeklyAwards: 0,
  photoWins: 0,
  inSync: 0,
  messages: 0,
});

/** Stats of everyone who ever appears in the group's data, plus each member's won questions. */
export function computeGroupStats(input: MemberCardInput): { stats: Map<string, MemberStats>; wins: Map<string, TopWin[]> } {
  const stats = new Map<string, MemberStats>();
  const wins = new Map<string, TopWin[]>();
  const of = (userId: string): MemberStats => {
    let s = stats.get(userId);
    if (!s) {
      s = empty();
      stats.set(userId, s);
    }
    return s;
  };

  for (const m of input.members) {
    const s = of(m.userId);
    s.streak = m.streak;
    s.bestStreak = Math.max(m.streak, m.bestStreak);
  }
  for (const q of input.questions) {
    if (q.isAnonymous) continue;
    for (const a of q.answers) {
      const s = of(a.userId);
      s.answers++;
      if (a.predictionCorrect !== null) s.predictionTotal++;
      if (a.predictionCorrect === true) s.predictionHits++;
    }
    const o = questionOutcome(q);
    for (const [userId, votes] of o.votesFor) of(userId).votesReceived += votes;
    for (const userId of o.inSyncUserIds) of(userId).inSync++;
    for (const key of o.winnerKeys) {
      const option = q.options.find((x) => x.key === key);
      if (option?.kind !== 'member') continue;
      of(option.userId).wins++;
      wins.set(option.userId, [
        ...(wins.get(option.userId) ?? []),
        {
          questionId: q.id,
          forDate: q.forDate.toISOString().slice(0, 10),
          renderedText: q.renderedText,
          percent: o.percentByKey.get(key) ?? 0,
          votes: o.votesByKey.get(key) ?? 0,
        },
      ]);
    }
  }
  for (const [userId, n] of input.messages) of(userId).messages = n;
  for (const [userId, n] of input.weeklyAwards) of(userId).weeklyAwards = n;
  for (const [userId, n] of input.photoWins) of(userId).photoWins = n;
  return { stats, wins };
}

interface TitleRule {
  key: TitleKey;
  /** Null = below the minimum data for this title. */
  score: (s: MemberStats) => number | null;
  /** Second criterion when the score is equal (higher wins). */
  tieBreak?: (s: MemberStats) => number;
}

const atLeast = (value: number, min: number) => (value >= min ? value : null);

const TITLE_RULES: TitleRule[] = [
  { key: 'star', score: (s) => atLeast(s.votesReceived, STAR_MIN_VOTES), tieBreak: (s) => s.wins },
  {
    key: 'oracle',
    score: (s) => (s.predictionTotal >= ORACLE_MIN_PREDICTIONS && s.predictionHits > 0 ? s.predictionHits / s.predictionTotal : null),
    tieBreak: (s) => s.predictionHits,
  },
  { key: 'loyal', score: (s) => atLeast(s.bestStreak, LOYAL_MIN_STREAK), tieBreak: (s) => s.streak },
  { key: 'inSync', score: (s) => atLeast(s.inSync, IN_SYNC_MIN_MATCHES), tieBreak: (s) => (s.answers ? s.inSync / s.answers : 0) },
  { key: 'chatterbox', score: (s) => atLeast(s.messages, CHATTERBOX_MIN_MESSAGES) },
  { key: 'photographer', score: (s) => atLeast(s.photoWins, PHOTOGRAPHER_MIN_WINS) },
  { key: 'weeklyChamp', score: (s) => atLeast(s.weeklyAwards, WEEKLY_CHAMP_MIN_AWARDS) },
];

/**
 * One holder per title: the best current member above the title's minimum. Ties → the rule's second criterion → who
 * has been in the group longer → smaller user id, so there is always exactly one "first in the group".
 */
export function titleHolders(stats: Map<string, MemberStats>, members: CardMemberInput[]): Map<TitleKey, string> {
  const current = members.filter((m) => !m.leftAt);
  const holders = new Map<TitleKey, string>();
  for (const rule of TITLE_RULES) {
    let best: { member: CardMemberInput; score: number; tie: number } | null = null;
    for (const member of current) {
      const s = stats.get(member.userId);
      const score = s ? rule.score(s) : null;
      if (!s || score === null) continue;
      const tie = rule.tieBreak?.(s) ?? 0;
      const better =
        !best ||
        score > best.score ||
        (score === best.score &&
          (tie > best.tie ||
            (tie === best.tie &&
              (member.joinedAt < best.member.joinedAt ||
                (member.joinedAt.getTime() === best.member.joinedAt.getTime() && member.userId < best.member.userId)))));
      if (better) best = { member, score, tie };
    }
    if (best) holders.set(rule.key, best.member.userId);
  }
  return holders;
}

/** Everything the card of one member needs. */
export function computeMemberCard(
  input: MemberCardInput,
  userId: string,
): { stats: MemberStats; topWins: TopWin[]; titles: TitleKey[] } {
  const { stats, wins } = computeGroupStats(input);
  const holders = titleHolders(stats, input.members);
  const topWins = [...(wins.get(userId) ?? [])]
    .sort((a, b) => b.percent - a.percent || b.votes - a.votes || b.forDate.localeCompare(a.forDate) || a.questionId.localeCompare(b.questionId))
    .slice(0, TOP_WINS);
  return {
    stats: stats.get(userId) ?? empty(),
    topWins,
    titles: TITLE_KEYS.filter((key) => holders.get(key) === userId),
  };
}
