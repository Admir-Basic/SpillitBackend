import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { PushQueue } from '../push/push.queue.js';
import { DAILY_SLOT } from './dispatch.service.js';

const QUIET_FROM = 23;
const QUIET_TO = 8;

function localHour(timeZone: string, at: Date): number {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(at));
}

/**
 * Worker jobs (PLAN §8, §9.3): "haven't voted yet" reminder N hours after the question of the day arrived
 * (never during quiet hours 23–08 group time — it waits until morning), and "your streak ends soon"
 * shortly before the question closes. Each is sent once per question.
 */
@Injectable()
export class RemindersService {
  private readonly logger = new Logger(RemindersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly push: PushQueue,
  ) {}

  async run(now: Date = new Date()): Promise<{ reminders: number; streakWarnings: number }> {
    const { limits } = await this.config.getPublicConfig();
    return {
      reminders: await this.voteReminders(now, limits.reminderAfterHours),
      streakWarnings: await this.streakWarnings(now, limits.streakWarningHours, limits.streakWarningMinDays),
    };
  }

  private async voteReminders(now: Date, afterHours: number): Promise<number> {
    const due = await this.prisma.groupQuestion.findMany({
      where: {
        slotKey: DAILY_SLOT,
        status: { not: 'CLOSED' },
        reminderSentAt: null,
        createdAt: { lte: new Date(now.getTime() - afterHours * 3_600_000) },
        group: { deletedAt: null },
      },
      select: { id: true, groupId: true, group: { select: { name: true, timezone: true } } },
      take: 500,
    });

    let sent = 0;
    for (const q of due) {
      const hour = localHour(q.group.timezone, now);
      if (hour >= QUIET_FROM || hour < QUIET_TO) continue;
      // Claim first so two workers never send the same reminder.
      const { count } = await this.prisma.groupQuestion.updateMany({
        where: { id: q.id, reminderSentAt: null },
        data: { reminderSentAt: now },
      });
      if (count === 0) continue;
      const targets = await this.prisma.groupMember.findMany({
        where: { groupId: q.groupId, leftAt: null, notifyReminders: true, user: { answers: { none: { groupQuestionId: q.id } } } },
        select: { userId: true },
      });
      if (targets.length === 0) continue;
      await this.push.enqueue({
        kind: 'reminder',
        userIds: targets.map((t) => t.userId),
        vars: { group: q.group.name },
        data: { type: 'question', groupId: q.groupId, questionId: q.id },
      });
      sent += targets.length;
    }
    if (sent) this.logger.log(`vote reminders → ${sent} member(s)`);
    return sent;
  }

  private async streakWarnings(now: Date, hoursBefore: number, minDays: number): Promise<number> {
    const due = await this.prisma.groupQuestion.findMany({
      where: {
        slotKey: DAILY_SLOT,
        status: { not: 'CLOSED' },
        streakWarningSentAt: null,
        closesAt: { gt: now, lte: new Date(now.getTime() + hoursBefore * 3_600_000) },
        group: { deletedAt: null },
      },
      select: { id: true, groupId: true, group: { select: { name: true } } },
      take: 500,
    });

    let sent = 0;
    for (const q of due) {
      const { count } = await this.prisma.groupQuestion.updateMany({
        where: { id: q.id, streakWarningSentAt: null },
        data: { streakWarningSentAt: now },
      });
      if (count === 0) continue;
      const atRisk = await this.prisma.groupMember.findMany({
        where: {
          groupId: q.groupId,
          leftAt: null,
          notifyReminders: true,
          streak: { gte: minDays },
          user: { answers: { none: { groupQuestionId: q.id } } },
        },
        select: { userId: true, streak: true },
      });
      // The text contains the streak length, so one push job per distinct length.
      const byStreak = new Map<number, string[]>();
      for (const m of atRisk) byStreak.set(m.streak, [...(byStreak.get(m.streak) ?? []), m.userId]);
      for (const [streak, userIds] of byStreak) {
        await this.push.enqueue({
          kind: 'streakWarning',
          userIds,
          vars: { group: q.group.name, count: streak },
          data: { type: 'question', groupId: q.groupId, questionId: q.id },
        });
      }
      sent += atRisk.length;
    }
    if (sent) this.logger.log(`streak warnings → ${sent} member(s)`);
    return sent;
  }
}
