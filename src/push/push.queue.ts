import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { JOBS, PUSH_QUEUE } from '../worker/queues.js';
import type { PushKind } from './push.messages.js';

/** One push per recipient, localised by the worker in each recipient's language. */
export interface PushJob {
  kind: PushKind;
  userIds: string[];
  /** `textByLocale`: {text} per recipient language (e.g. a localised prompt); `text` is the fallback. */
  vars: { group?: string; name?: string; count?: number; text?: string; textByLocale?: Record<string, string> };
  /** Delivered to the app; used for navigation on tap (e.g. { groupId }). */
  data: Record<string, string>;
}

@Injectable()
export class PushQueue {
  private readonly logger = new Logger(PushQueue.name);

  constructor(@InjectQueue(PUSH_QUEUE) private readonly queue: Queue<PushJob>) {}

  /** Fire-and-forget: a push failing to enqueue must never fail the user's request. */
  async enqueue(job: PushJob): Promise<void> {
    if (job.userIds.length === 0) return;
    try {
      await this.queue.add(JOBS.sendPush, job, {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: 1000,
        removeOnFail: 1000,
      });
    } catch (err) {
      this.logger.warn(`Could not enqueue push ${job.kind}: ${(err as Error).message}`);
    }
  }
}
