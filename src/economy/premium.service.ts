import { Injectable } from '@nestjs/common';
import type { Prisma, PremiumSource } from '../generated/prisma/client.js';

type Tx = Prisma.TransactionClient;

/**
 * Premium (PLAN §7.3) as Entitlement rows; User.isPremium / Group.isPremium are caches recomputed from active rows.
 * - Premium profile: answer coins × multiplier, free streak save per month, no ads.
 * - Premium group: extra question(s) per day, no ads for everyone in the group.
 */
@Injectable()
export class PremiumService {
  async grantProfile(tx: Tx, userId: string, source: PremiumSource): Promise<boolean> {
    const has = await tx.entitlement.findFirst({
      where: { userId, type: 'PREMIUM_PROFILE', revokedAt: null },
      select: { id: true },
    });
    if (has) return false;
    await tx.entitlement.create({ data: { userId, type: 'PREMIUM_PROFILE', source } });
    await tx.user.update({ where: { id: userId }, data: { isPremium: true, premiumSource: source } });
    return true;
  }

  async grantGroup(tx: Tx, groupId: string, userId: string, source: PremiumSource): Promise<boolean> {
    const has = await tx.entitlement.findFirst({
      where: { groupId, type: 'PREMIUM_GROUP', revokedAt: null },
      select: { id: true },
    });
    if (has) return false;
    await tx.entitlement.create({ data: { groupId, userId, type: 'PREMIUM_GROUP', source } });
    await tx.group.update({ where: { id: groupId }, data: { isPremium: true } });
    return true;
  }

  /** Refunds: revoke and recompute the caches. */
  async revoke(tx: Tx, where: { userId?: string; groupId?: string; type: 'PREMIUM_PROFILE' | 'PREMIUM_GROUP' }): Promise<void> {
    const filter =
      where.type === 'PREMIUM_PROFILE'
        ? { userId: where.userId, type: where.type, revokedAt: null }
        : { groupId: where.groupId, type: where.type, revokedAt: null };
    await tx.entitlement.updateMany({ where: filter, data: { revokedAt: new Date() } });
    if (where.type === 'PREMIUM_PROFILE' && where.userId) {
      const left = await tx.entitlement.findFirst({
        where: { userId: where.userId, type: 'PREMIUM_PROFILE', revokedAt: null },
        select: { source: true },
      });
      await tx.user.update({
        where: { id: where.userId },
        data: { isPremium: !!left, premiumSource: left?.source ?? null },
      });
    }
    if (where.type === 'PREMIUM_GROUP' && where.groupId) {
      const left = await tx.entitlement.count({ where: { groupId: where.groupId, type: 'PREMIUM_GROUP', revokedAt: null } });
      await tx.group.update({ where: { id: where.groupId }, data: { isPremium: left > 0 } });
    }
  }
}
