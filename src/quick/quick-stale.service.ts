import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { RealtimeEmitter } from '../realtime/realtime.emitter.js';
import { QUICK_IDLE_TTL_MS, QUICK_LOBBY_TTL_MS } from './quick.logic.js';
import { emitQuickUpdated, endQuickGameTx, lockQuickGame } from './quick.state.js';

/**
 * Worker job (every 5 min, PLAN §3.7): a lobby with no activity for 30 min is CANCELLED, a running game with no
 * activity for 2 h is FINISHED (its open question closes). Joins, answers and admin actions count as activity.
 */
@Injectable()
export class QuickStaleService {
  private readonly logger = new Logger(QuickStaleService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeEmitter,
  ) {}

  async expire(now: Date = new Date()): Promise<number> {
    const lobbyBefore = new Date(now.getTime() - QUICK_LOBBY_TTL_MS);
    const idleBefore = new Date(now.getTime() - QUICK_IDLE_TTL_MS);
    const stale = await this.prisma.quickGame.findMany({
      where: {
        OR: [
          { status: 'LOBBY', lastActivityAt: { lt: lobbyBefore } },
          { status: 'PLAYING', lastActivityAt: { lt: idleBefore } },
        ],
      },
      select: { id: true },
      take: 200,
    });
    let ended = 0;
    for (const { id } of stale) {
      try {
        const done = await this.prisma.$transaction(async (tx) => {
          const game = await lockQuickGame(tx, id);
          // Re-check under the lock: someone may have just played on.
          if (!game) return false;
          const expired =
            (game.status === 'LOBBY' && game.lastActivityAt < lobbyBefore) ||
            (game.status === 'PLAYING' && game.lastActivityAt < idleBefore);
          if (!expired) return false;
          await endQuickGameTx(tx, game, now, game.status === 'LOBBY' ? 'CANCELLED' : 'FINISHED');
          return true;
        });
        if (done) {
          ended++;
          await emitQuickUpdated(this.prisma, this.realtime, id);
        }
      } catch (err) {
        this.logger.error(`expiring quick game ${id} failed: ${(err as Error).message}`);
      }
    }
    if (ended) this.logger.log(`expired ${ended} quick game(s)`);
    return ended;
  }
}
