import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { RateLimitService } from '../redis/rate-limit.service.js';
import { RealtimeEmitter } from '../realtime/realtime.emitter.js';
import { QuestionsService } from '../questions/questions.service.js';
import type { AnswerRequest } from '../questions/questions.schemas.js';
import { conflict, forbidden, notFound } from '../common/errors.js';
import { nicknameTaken, normalizeJoinCode } from './quick.logic.js';
import { emitQuickUpdated, lockQuickGame } from './quick.state.js';
import { QuickGameService } from './quick-game.service.js';
import type { JoinQuickAsGuestRequest, QuickGuestState } from './quick.schemas.js';

const isActiveStatus = (status: string) => status === 'LOBBY' || status === 'PLAYING';

/**
 * Guests in a quick game (PLAN §3.12): someone at the party opens the web link, picks a nickname and plays in the
 * browser. A guest is a normal anonymous `User` with a `QuickGamePlayer` row that has `guestNickname` — and NO
 * `GroupMember` row, so every /groups/:id route keeps rejecting them. These routes are authorised by the player row
 * alone and return nothing about the group except this one game.
 */
@Injectable()
export class QuickGuestService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly rateLimit: RateLimitService,
    private readonly realtime: RealtimeEmitter,
    private readonly questions: QuestionsService,
    private readonly games: QuickGameService,
  ) {}

  /**
   * Join through the web link. Idempotent for the same user; a removed guest cannot come back. A member of the group
   * who opens the link simply joins as a normal player.
   */
  async join(code: string, userId: string, input: JoinQuickAsGuestRequest): Promise<QuickGuestState> {
    await this.rateLimit.hit(`quick-guest:join:${userId}`, 20, 600);
    const found = await this.prisma.quickGame.findUnique({
      where: { joinCode: normalizeJoinCode(code) },
      select: { id: true, groupId: true },
    });
    if (!found) throw notFound('Quick game not found');
    const { id: gameId, groupId } = found;
    const [{ features, limits }, membership] = await Promise.all([
      this.config.getPublicConfig(),
      this.prisma.groupMember.findUnique({ where: { groupId_userId: { groupId, userId } }, select: { leftAt: true } }),
    ]);
    const isMember = !!membership && !membership.leftAt;
    if (!isMember) await this.questions.assertCleanText([input.nickname]);

    const changed = await this.prisma.$transaction(async (tx) => {
      // Joins are serialised on the game row: the guest limit and nickname uniqueness hold under concurrency.
      const game = await lockQuickGame(tx, gameId);
      if (!game) throw notFound('Quick game not found');
      const existing = await tx.quickGamePlayer.findUnique({ where: { gameId_userId: { gameId, userId } } });
      if (existing?.removedAt) throw conflict('QUICK_GUESTS_OFF', 'The host removed you from this game');

      if (isMember) {
        if (existing) return false;
        if (!isActiveStatus(game.status)) throw conflict('INVALID_STATE', 'The game is over');
        await tx.quickGamePlayer.create({ data: { gameId, userId } });
        await tx.quickGame.update({ where: { id: gameId }, data: { lastActivityAt: new Date() } });
        return true;
      }

      if (existing?.guestNickname) return false;
      if (!isActiveStatus(game.status) || !game.allowGuests || features.quickGuests === false) {
        throw conflict('QUICK_GUESTS_OFF', 'This game is not taking guests');
      }
      const guests = await tx.quickGamePlayer.findMany({
        where: { gameId, guestNickname: { not: null } },
        select: { guestNickname: true, removedAt: true },
      });
      if (guests.filter((g) => !g.removedAt).length >= limits.quickMaxGuests) {
        throw conflict('QUICK_GAME_FULL', 'This game has no room for more guests');
      }
      const members = await tx.groupMember.findMany({ where: { groupId, leftAt: null }, select: { nickname: true } });
      const taken = [...guests.flatMap((g) => (g.guestNickname ? [g.guestNickname] : [])), ...members.map((m) => m.nickname)];
      if (nicknameTaken(input.nickname, taken)) throw conflict('NICKNAME_TAKEN', 'Someone in this game already uses that nickname');

      // `existing` here = a former member who left the group: their old player row becomes a guest row.
      await tx.quickGamePlayer.upsert({
        where: { gameId_userId: { gameId, userId } },
        create: { gameId, userId, guestNickname: input.nickname },
        update: { guestNickname: input.nickname },
      });
      await tx.quickGame.update({ where: { id: gameId }, data: { lastActivityAt: new Date() } });
      return true;
    });
    if (changed) await emitQuickUpdated(this.prisma, this.realtime, gameId);
    return this.games.guestState(gameId, userId);
  }

  /** Polled by the web page every ~2 s. */
  async get(gameId: string, userId: string): Promise<QuickGuestState> {
    await this.rateLimit.hit(`quick-guest:state:${userId}`, 120, 60);
    return this.games.guestState(gameId, userId);
  }

  async answer(gameId: string, questionId: string, userId: string, input: AnswerRequest): Promise<QuickGuestState> {
    await this.rateLimit.hit(`quick-guest:answer:${userId}`, 60, 60);
    const game = await this.prisma.quickGame.findUnique({
      where: { id: gameId },
      select: {
        groupId: true,
        players: { where: { userId }, select: { guestNickname: true, removedAt: true } },
        questions: { where: { id: questionId }, select: { id: true } },
      },
    });
    const me = game?.players[0];
    if (!game || !me) throw notFound('Quick game not found');
    if (me.removedAt) throw forbidden('NOT_A_MEMBER', 'The host removed you from this game');
    if (game.questions.length === 0) throw notFound('Question not found');

    const membership = await this.prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId: game.groupId, userId } },
      select: { leftAt: true },
    });
    if (membership && !membership.leftAt) {
      // A group member playing through the web link votes like in the app (coins and all).
      await this.questions.answer(game.groupId, questionId, userId, input);
    } else {
      if (!me.guestNickname) throw notFound('Quick game not found');
      await this.questions.answerAsQuickGuest(gameId, questionId, userId, input);
    }
    return this.games.guestState(gameId, userId);
  }
}
