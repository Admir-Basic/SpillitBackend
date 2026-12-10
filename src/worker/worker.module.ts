import { BullModule, InjectQueue } from '@nestjs/bullmq';
import { Module, OnApplicationBootstrap } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { LoggerModule } from 'nestjs-pino';
import { env } from '../config/env.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { DispatchModule } from '../questions/dispatch.module.js';
import { PushModule } from '../push/push.module.js';
import { RedisModule } from '../redis/redis.module.js';
import { RealtimeModule } from '../realtime/realtime.module.js';
import { PushProcessor } from '../push/push.processor.js';
import { BroadcastsWorkerModule } from '../admin/ops/broadcasts-worker.module.js';
import { RecapsModule } from '../recaps/recaps.module.js';
import { PredictionsModule } from '../questions/predictions.module.js';
import { AwardsModule } from '../awards/awards.module.js';
import { QuickWorkerModule } from '../quick/quick.module.js';
import { PhotoWorkerModule } from '../photo/photo-worker.module.js';
import { QuestionsProcessor } from './questions.processor.js';
import { JOBS, QUESTIONS_QUEUE, redisConnection } from './queues.js';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: env().LOG_LEVEL,
        transport:
          env().NODE_ENV === 'development'
            ? { target: 'pino-pretty', options: { singleLine: true } }
            : undefined,
      },
    }),
    PrismaModule,
    BullModule.forRoot({ connection: redisConnection() }),
    BullModule.registerQueue({ name: QUESTIONS_QUEUE }),
    RedisModule,
    RealtimeModule,
    PushModule,
    DispatchModule,
    RecapsModule,
    PredictionsModule,
    AwardsModule,
    QuickWorkerModule,
    PhotoWorkerModule,
    // Scheduled push broadcasts from the dashboard (every minute, own queue).
    BroadcastsWorkerModule,
  ],
  providers: [QuestionsProcessor, PushProcessor],
})
export class WorkerModule implements OnApplicationBootstrap {
  constructor(@InjectQueue(QUESTIONS_QUEUE) private readonly questions: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.questions.upsertJobScheduler(
      JOBS.dispatchDaily,
      { pattern: '* * * * *' },
      { name: JOBS.dispatchDaily, opts: { removeOnComplete: 100, removeOnFail: 500 } },
    );
    await this.questions.upsertJobScheduler(
      JOBS.reminders,
      { pattern: '*/5 * * * *' },
      { name: JOBS.reminders, opts: { removeOnComplete: 100, removeOnFail: 500 } },
    );
    await this.questions.upsertJobScheduler(
      JOBS.quickStale,
      { pattern: '*/5 * * * *' },
      { name: JOBS.quickStale, opts: { removeOnComplete: 100, removeOnFail: 500 } },
    );
    await this.questions.upsertJobScheduler(
      JOBS.photoClose,
      { pattern: '* * * * *' },
      { name: JOBS.photoClose, opts: { removeOnComplete: 100, removeOnFail: 500 } },
    );
    await this.questions.upsertJobScheduler(
      JOBS.photoCleanup,
      { pattern: '23 * * * *' },
      { name: JOBS.photoCleanup, opts: { removeOnComplete: 100, removeOnFail: 500 } },
    );
    await this.questions.upsertJobScheduler(
      JOBS.recaps,
      { pattern: '7 * * * *' },
      { name: JOBS.recaps, opts: { removeOnComplete: 100, removeOnFail: 500 } },
    );
    await this.questions.upsertJobScheduler(
      JOBS.weeklyAwards,
      { pattern: '11 * * * *' },
      { name: JOBS.weeklyAwards, opts: { removeOnComplete: 100, removeOnFail: 500 } },
    );
  }
}
