import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { BroadcastsService } from './broadcasts.service.js';

export const BROADCASTS_QUEUE = 'broadcasts';
const SEND_DUE_JOB = 'send-due-broadcasts';

@Processor(BROADCASTS_QUEUE)
export class BroadcastsProcessor extends WorkerHost {
  private readonly logger = new Logger(BroadcastsProcessor.name);

  constructor(private readonly broadcasts: BroadcastsService) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name !== SEND_DUE_JOB) {
      this.logger.warn(`Unknown job ${job.name}`);
      return;
    }
    const sent = await this.broadcasts.sendDue();
    if (sent > 0) this.logger.log(`sent ${sent} scheduled broadcast(s)`);
  }
}

/**
 * Worker side of push broadcasts (imported by WorkerModule only): every minute sends scheduled broadcasts whose
 * time has passed. Needs PrismaModule, PushModule (global) and BullModule.forRoot from the worker app.
 */
@Module({
  imports: [BullModule.registerQueue({ name: BROADCASTS_QUEUE })],
  providers: [BroadcastsService, BroadcastsProcessor],
})
export class BroadcastsWorkerModule implements OnApplicationBootstrap {
  constructor(@InjectQueue(BROADCASTS_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      SEND_DUE_JOB,
      { pattern: '* * * * *' },
      { name: SEND_DUE_JOB, opts: { removeOnComplete: 100, removeOnFail: 500 } },
    );
  }
}
