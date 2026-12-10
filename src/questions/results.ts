import type { StoredOption } from './render.js';

/** Aggregating answers into results (PLAN §5.3). Pure — unit-tested in results.spec.ts. */

export interface AnswerRow {
  userId: string;
  choice: string[];
}

export interface OptionTally {
  key: string;
  votes: number;
  /** Share of voters who picked this option, 0–100 (for multi-select the sum can exceed 100). */
  percent: number;
  /** Voter user ids — always empty for anonymous questions. */
  voterIds: string[];
}

export interface Tally {
  totalVotes: number;
  /** Anonymous question below the minimum vote count: no aggregate is exposed yet. */
  hidden: boolean;
  options: OptionTally[];
  winnerKeys: string[];
}

export function tally(
  options: StoredOption[],
  answers: AnswerRow[],
  opts: { isAnonymous: boolean; anonymousMinVotes: number },
): Tally {
  const totalVotes = answers.length;
  if (opts.isAnonymous && totalVotes < opts.anonymousMinVotes) {
    return { totalVotes, hidden: true, options: [], winnerKeys: [] };
  }

  const byKey = new Map(options.map((o) => [o.key, { key: o.key, votes: 0, voterIds: [] as string[] }]));
  for (const a of answers) {
    for (const key of new Set(a.choice)) {
      const row = byKey.get(key);
      if (!row) continue;
      row.votes++;
      if (!opts.isAnonymous) row.voterIds.push(a.userId);
    }
  }

  const order = new Map(options.map((o, i) => [o.key, i]));
  const rows = [...byKey.values()]
    .map((r) => ({ ...r, percent: totalVotes ? Math.round((r.votes / totalVotes) * 100) : 0 }))
    .sort((a, b) => b.votes - a.votes || order.get(a.key)! - order.get(b.key)!);

  const top = rows[0]?.votes ?? 0;
  return {
    totalVotes,
    hidden: false,
    options: rows,
    winnerKeys: top > 0 ? rows.filter((r) => r.votes === top).map((r) => r.key) : [],
  };
}

export interface TeamSplitRow {
  userId: string;
  /** The team most voters put this member in (ties → first team). */
  teamKey: string;
  /** Share of voters who agree, 0–100. */
  percent: number;
}

export interface TeamsTally {
  totalVotes: number;
  /** Per team: how many members ended up there by majority. */
  options: OptionTally[];
  split: TeamSplitRow[];
}

/** TEAMS (PLAN §5): every voter splits the members into 2 teams; the result is the most common placement per member. */
export function tallyTeams(
  teamKeys: string[],
  assigneeIds: string[],
  answers: { userId: string; assignment: Map<string, string> }[],
): TeamsTally {
  const totalVotes = answers.length;
  const split: TeamSplitRow[] = assigneeIds.map((userId) => {
    const counts = teamKeys.map((k) => answers.filter((a) => a.assignment.get(userId) === k).length);
    const best = counts.indexOf(Math.max(...counts));
    return {
      userId,
      teamKey: teamKeys[best]!,
      percent: totalVotes ? Math.round((counts[best]! / totalVotes) * 100) : 0,
    };
  });
  const options = teamKeys.map((key) => {
    const voterIds = split.filter((s) => s.teamKey === key).map((s) => s.userId);
    return {
      key,
      votes: voterIds.length,
      percent: assigneeIds.length ? Math.round((voterIds.length / assigneeIds.length) * 100) : 0,
      voterIds,
    };
  });
  return { totalVotes, options, split };
}
