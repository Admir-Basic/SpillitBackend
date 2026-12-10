import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { RealtimeEmitter } from '../realtime/realtime.emitter.js';
import { notFound } from '../common/errors.js';
import { PhotoChallengeService } from '../photo/photo-challenge.service.js';

type Tx = Prisma.TransactionClient;
/** Work to run after the DB transaction committed (socket events). */
export type AfterCommit = () => void | Promise<void>;

export interface DeletionResult {
  /** false = the account was already deleted (no-op). */
  deleted: boolean;
  leftGroups: number;
  revokedTokens: number;
  avatarUrl: string | null;
  effects: AfterCommit[];
}

/**
 * Account deletion (PLAN §14.1), shared by the app (`DELETE /v1/me`) and the dashboard:
 * deletedAt + anonymised profile, tokens revoked, push tokens and sign-in links removed, and the user leaves
 * every group like the app's "leave" (memberCount, admin hand-over to the longest-standing member, an empty
 * group is deleted). Chat shows the author as a deleted user. Photo challenge photos are deleted (files through
 * `effects`, after commit). Runs inside the caller's transaction.
 */
@Injectable()
export class AccountDeletionService {
  constructor(
    private readonly realtime: RealtimeEmitter,
    private readonly photos: PhotoChallengeService,
  ) {}

  async deleteTx(tx: Tx, userId: string): Promise<DeletionResult> {
    const now = new Date();
    const [row] = await tx.$queryRaw<{ deletedAt: Date | null; avatarUrl: string | null }[]>`
      SELECT "deletedAt", "avatarUrl" FROM "User" WHERE id = ${userId}::uuid FOR UPDATE`;
    if (!row) throw notFound('User not found');
    if (row.deletedAt) return { deleted: false, leftGroups: 0, revokedTokens: 0, avatarUrl: null, effects: [] };

    await tx.user.update({ where: { id: userId }, data: { deletedAt: now, displayName: null, avatarUrl: null } });
    const revoked = await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
    await tx.device.updateMany({ where: { userId }, data: { pushToken: null } });
    await tx.authIdentity.deleteMany({ where: { userId } });
    await tx.joinRequest.updateMany({ where: { userId, status: 'PENDING' }, data: { status: 'REJECTED', decidedAt: now } });

    const effects: AfterCommit[] = [];
    const memberships = await tx.groupMember.findMany({
      where: { userId, leftAt: null },
      include: { group: { select: { id: true, adminId: true, deletedAt: true } } },
    });
    for (const m of memberships) {
      await tx.groupMember.update({ where: { id: m.id }, data: { leftAt: now, role: 'MEMBER' } });
      if (m.group.deletedAt) continue;
      const groupId = m.group.id;
      const g = await tx.group.update({ where: { id: groupId }, data: { memberCount: { decrement: 1 } } });
      effects.push(() => this.realtime.leaveGroup(userId, groupId));
      if (g.memberCount <= 0) {
        await tx.group.update({ where: { id: groupId }, data: { deletedAt: now } });
        continue;
      }
      if (m.group.adminId === userId) {
        const next = await tx.groupMember.findFirst({ where: { groupId, leftAt: null }, orderBy: { joinedAt: 'asc' } });
        if (next) {
          await tx.groupMember.update({ where: { id: next.id }, data: { role: 'ADMIN' } });
          await tx.group.update({ where: { id: groupId }, data: { adminId: next.userId } });
        }
      }
      const memberCount = g.memberCount;
      effects.push(() => this.realtime.toGroup(groupId, 'member:left', { groupId, userId, memberCount }));
    }
    // Photo challenge (PLAN §3.13): the user's photos go — rows now, files after commit.
    effects.push(...(await this.photos.removeUserPhotosTx(tx, userId)));
    return {
      deleted: true,
      leftGroups: memberships.length,
      revokedTokens: revoked.count,
      avatarUrl: row.avatarUrl,
      effects,
    };
  }
}
