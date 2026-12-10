import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { CoinsService, type CoinResult } from '../economy/coins.service.js';
import { PushQueue } from '../push/push.queue.js';
import { pickWinner } from './photo.logic.js';
import { PhotoChallengeService } from './photo-challenge.service.js';

/**
 * Closes photo challenges whose time is up (worker, every minute — PLAN §3.13): winner = most votes (tie → the
 * earlier photo) when there are at least 2 photos and 1 vote; the winner gets `rewards.photoWin` coins exactly once
 * (idempotency key per challenge) and the group gets a push.
 */
@Injectable()
export class PhotoCloseService {
  private readonly logger = new Logger(PhotoCloseService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly coins: CoinsService,
    private readonly push: PushQueue,
    private readonly photos: PhotoChallengeService,
  ) {}

  /** Returns how many challenges were closed. */
  async closeDue(now: Date = new Date(), limit = 200): Promise<number> {
    const due = await this.prisma.photoChallenge.findMany({
      where: { status: 'OPEN', closesAt: { lte: now } },
      select: { id: true },
      orderBy: { closesAt: 'asc' },
      take: limit,
    });
    let closed = 0;
    for (const { id } of due) {
      try {
        if (await this.close(id, now)) closed++;
      } catch (err) {
        this.logger.error(`closing photo challenge ${id} failed: ${(err as Error).message}`);
      }
    }
    return closed;
  }

  /** Closes one challenge now (whatever its closesAt). False when it was already closed. */
  async close(challengeId: string, now: Date = new Date()): Promise<boolean> {
    const { rewards } = await this.config.getPublicConfig();
    const out = await this.prisma.$transaction(async (tx) => {
      const challenge = await this.photos.lock(tx, challengeId);
      if (!challenge || challenge.status !== 'OPEN') return null;
      const group = await tx.group.findUnique({ where: { id: challenge.groupId }, select: { name: true, deletedAt: true } });

      await this.photos.recount(tx, challengeId);
      const submissions = await tx.photoSubmission.findMany({
        where: { challengeId, removedAt: null },
        select: { id: true, userId: true, votesCount: true, createdAt: true },
      });
      // A deleted group just gets its challenge closed.
      const winner = group && !group.deletedAt ? pickWinner(submissions.map((s) => ({ ...s, votes: s.votesCount }))) : null;

      let coins: CoinResult | null = null;
      if (winner && rewards.photoWin > 0) {
        coins = await this.coins.apply(tx, {
          userId: winner.userId,
          amount: rewards.photoWin,
          reason: 'PHOTO_WIN',
          refType: 'photoChallenge',
          refId: challengeId,
          idempotencyKey: `photo-win:${challengeId}`,
        });
      }
      await tx.photoChallenge.update({
        where: { id: challengeId },
        data: { status: 'CLOSED', closedAt: now, winnerSubmissionId: winner?.id ?? null },
      });
      return { groupId: challenge.groupId, groupName: group?.name ?? '', winnerUserId: winner?.userId ?? null, coins };
    });
    if (!out) return false;

    this.photos.emitUpdated(out.groupId, challengeId);
    if (out.winnerUserId) {
      if (out.coins) this.coins.notify(out.winnerUserId, out.coins, 'PHOTO_WIN');
      const members = await this.prisma.groupMember.findMany({
        where: { groupId: out.groupId },
        select: { userId: true, nickname: true, leftAt: true, notifyDaily: true },
      });
      await this.push.enqueue({
        kind: 'photoWinner',
        userIds: members.filter((m) => !m.leftAt && m.notifyDaily).map((m) => m.userId),
        vars: { group: out.groupName, name: members.find((m) => m.userId === out.winnerUserId)?.nickname ?? '' },
        data: { type: 'photo', groupId: out.groupId, challengeId },
      });
    }
    return true;
  }
}
