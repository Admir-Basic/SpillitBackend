import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { Expo, type ExpoPushMessage } from 'expo-server-sdk';
import { env } from '../config/env.js';
import { normalizeLocale } from '../common/i18n.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PUSH_QUEUE } from '../worker/queues.js';
import { renderPush } from './push.messages.js';
import type { PushJob } from './push.queue.js';

/** Worker side of pushes: resolves devices, localises the text and sends through Expo (FCM/APNs). */
@Processor(PUSH_QUEUE)
export class PushProcessor extends WorkerHost {
  private readonly logger = new Logger(PushProcessor.name);
  private readonly expo = new Expo({ accessToken: env().EXPO_ACCESS_TOKEN || undefined });

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async process(job: Job<PushJob>): Promise<void> {
    const { kind, userIds, vars, data } = job.data;
    const devices = await this.prisma.device.findMany({
      where: { userId: { in: userIds }, pushToken: { not: null }, user: { deletedAt: null, bannedAt: null } },
      select: { id: true, pushToken: true, locale: true, user: { select: { locale: true } } },
    });

    const messages: ExpoPushMessage[] = [];
    const deviceIds: string[] = [];
    for (const d of devices) {
      if (!Expo.isExpoPushToken(d.pushToken)) continue;
      const text = renderPush(kind, normalizeLocale(d.user.locale ?? d.locale), vars);
      messages.push({ to: d.pushToken, title: text.title, body: text.body, data, sound: 'default' });
      deviceIds.push(d.id);
    }
    if (messages.length === 0) return;

    let offset = 0;
    for (const chunk of this.expo.chunkPushNotifications(messages)) {
      const tickets = await this.expo.sendPushNotificationsAsync(chunk);
      const dead: string[] = [];
      tickets.forEach((t, i) => {
        if (t.status === 'error') {
          if (t.details?.error === 'DeviceNotRegistered') dead.push(deviceIds[offset + i]!);
          else this.logger.warn(`Push error: ${t.message}`);
        }
      });
      if (dead.length) {
        await this.prisma.device.updateMany({ where: { id: { in: dead } }, data: { pushToken: null } });
      }
      offset += chunk.length;
    }
    this.logger.debug(`push ${kind} → ${messages.length} device(s)`);
  }
}
