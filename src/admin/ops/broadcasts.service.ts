import { Injectable, Logger } from '@nestjs/common';
import type { Broadcast, Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { PushQueue } from '../../push/push.queue.js';
import { normalizeLocale } from '../../common/i18n.js';
import type { AdminBroadcastAudience } from './admin-ops.schemas.js';

const CHUNK = 500;
const DAY = 86_400_000;

/**
 * Push broadcast delivery (PLAN §10.8) — used by the API (send-now, audience preview) and by the worker
 * (`sendDue` every minute for scheduled broadcasts). No admin/audit dependencies so the worker can use it.
 */
@Injectable()
export class BroadcastsService {
  private readonly logger = new Logger(BroadcastsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushQueue,
  ) {}

  /** Users matching the audience: not banned/deleted, with at least one push-enabled device. */
  async audienceUserIds(audience: AdminBroadcastAudience, now = new Date()): Promise<string[]> {
    const where: Prisma.UserWhereInput = {
      bannedAt: null,
      deletedAt: null,
      isPremium: audience.premium,
      devices: { some: { pushToken: { not: null }, platform: audience.platform } },
    };
    if (audience.inactiveDays) {
      const cutoff = new Date(now.getTime() - audience.inactiveDays * DAY);
      where.OR = [{ lastSeenAt: { lt: cutoff } }, { lastSeenAt: null, createdAt: { lt: cutoff } }];
    }
    const users = await this.prisma.user.findMany({ where, select: { id: true, locale: true }, orderBy: { id: 'asc' } });
    // User.locale is a free string (old clients, hr/sr…) — match on the normalised language, like the push texts.
    return users.filter((u) => !audience.locale || normalizeLocale(u.locale) === audience.locale).map((u) => u.id);
  }

  /**
   * Claims the broadcast (sentAt set atomically → never sent twice), queues `broadcast` pushes in chunks of 500
   * and stores sentCount. Returns null when it was already sent.
   */
  async send(id: string, now = new Date()): Promise<Broadcast | null> {
    const claimed = await this.prisma.broadcast.updateMany({ where: { id, sentAt: null }, data: { sentAt: now } });
    if (claimed.count === 0) return null;
    const b = await this.prisma.broadcast.findUniqueOrThrow({ where: { id } });
    const userIds = await this.audienceUserIds((b.audience ?? {}) as AdminBroadcastAudience, now);
    for (let i = 0; i < userIds.length; i += CHUNK) {
      await this.push.enqueue({
        kind: 'broadcast',
        userIds: userIds.slice(i, i + CHUNK),
        vars: { group: b.title, text: b.body },
        data: { type: 'broadcast', broadcastId: b.id },
      });
    }
    this.logger.log(`broadcast ${b.id} → ${userIds.length} user(s)`);
    return this.prisma.broadcast.update({ where: { id }, data: { sentCount: userIds.length } });
  }

  /** Worker (every minute): sends scheduled broadcasts whose time has come. Returns how many were sent. */
  async sendDue(now = new Date()): Promise<number> {
    const due = await this.prisma.broadcast.findMany({
      where: { sentAt: null, scheduledAt: { lte: now } },
      orderBy: { scheduledAt: 'asc' },
      select: { id: true },
    });
    let sent = 0;
    for (const b of due) {
      if (await this.send(b.id, now)) sent++;
    }
    return sent;
  }
}
