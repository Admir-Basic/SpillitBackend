import type { Prisma, QuickGame, QuickGameStatus } from '../generated/prisma/client.js';
import type { RealtimeEmitter } from '../realtime/realtime.emitter.js';
import type { QuickUpdatedEvent } from '../realtime/socket-events.js';

/**
 * Quick game state helpers shared by the API (QuickGameService, answers in QuestionsService) and the worker
 * (stale games). Every state change runs in a transaction that first locks the QuickGame row.
 */

type Db = Prisma.TransactionClient;

/** SELECT … FOR UPDATE on the game row, then the fresh row (null if it doesn't exist). */
export async function lockQuickGame(tx: Db, gameId: string): Promise<QuickGame | null> {
  await tx.$queryRaw`SELECT id FROM "QuickGame" WHERE id = ${gameId}::uuid FOR UPDATE`;
  return tx.quickGame.findUnique({ where: { id: gameId } });
}

/**
 * Players who count: joined members who are still in the group + guests (PLAN §3.12) the host hasn't removed.
 */
export const activePlayersWhere = (gameId: string, groupId: string): Prisma.QuickGamePlayerWhereInput => ({
  gameId,
  removedAt: null,
  OR: [{ guestNickname: { not: null } }, { user: { memberships: { some: { groupId, leftAt: null } } } }],
});

/** Number of active players (the "everyone voted" threshold). */
export function activePlayersCount(db: Db, gameId: string, groupId: string): Promise<number> {
  return db.quickGamePlayer.count({ where: activePlayersWhere(gameId, groupId) });
}

/** Active players who haven't voted on the question yet. 0 = everyone voted. */
export function pendingPlayersCount(db: Db, gameId: string, groupId: string, questionId: string): Promise<number> {
  return db.quickGamePlayer.count({
    where: { ...activePlayersWhere(gameId, groupId), user: { answers: { none: { groupQuestionId: questionId } } } },
  });
}

/** Is this player row active for a game of `groupId`? (guest not removed, or a member still in the group) */
export function isActivePlayer(
  player: { guestNickname: string | null; removedAt: Date | null } | null | undefined,
  isCurrentMember: boolean,
): boolean {
  return !!player && !player.removedAt && (player.guestNickname !== null || isCurrentMember);
}

/**
 * Ends a game: closes its open question(s) and sets FINISHED (≥ 1 question played) or CANCELLED (still in the lobby),
 * unless `status` is given. Caller holds the row lock.
 */
export async function endQuickGameTx(
  tx: Db,
  game: Pick<QuickGame, 'id' | 'currentIndex'>,
  now: Date,
  status?: Extract<QuickGameStatus, 'FINISHED' | 'CANCELLED'>,
): Promise<QuickGameStatus> {
  const final = status ?? (game.currentIndex >= 0 ? 'FINISHED' : 'CANCELLED');
  await tx.groupQuestion.updateMany({
    where: { quickGameId: game.id, status: { not: 'CLOSED' } },
    data: { status: 'CLOSED', closedAt: now },
  });
  await tx.quickGame.update({ where: { id: game.id }, data: { status: final, finishedAt: now, lastActivityAt: now } });
  return final;
}

export async function quickUpdatedPayload(db: Db, gameId: string): Promise<QuickUpdatedEvent | null> {
  const game = await db.quickGame.findUnique({ where: { id: gameId } });
  if (!game) return null;
  const current = game.currentQuestionId
    ? await db.groupQuestion.findUnique({ where: { id: game.currentQuestionId }, select: { status: true, answersCount: true } })
    : null;
  return {
    groupId: game.groupId,
    gameId: game.id,
    status: game.status,
    currentIndex: game.currentIndex,
    currentQuestionId: game.currentQuestionId,
    currentQuestionStatus: current ? (current.status === 'CLOSED' ? 'CLOSED' : 'OPEN') : null,
    answeredCount: current?.answersCount ?? 0,
    playersCount: await activePlayersCount(db, game.id, game.groupId),
  };
}

/** `quick:updated` to the group room (best-effort, after the transaction committed). */
export async function emitQuickUpdated(db: Db, realtime: RealtimeEmitter, gameId: string): Promise<void> {
  const payload = await quickUpdatedPayload(db, gameId);
  if (payload) realtime.toGroup(payload.groupId, 'quick:updated', payload);
}
