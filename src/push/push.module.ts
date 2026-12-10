import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { PUSH_QUEUE } from '../worker/queues.js';
import { PushQueue } from './push.queue.js';

/** Producer side (API + worker). Requires BullModule.forRoot in the importing app. */
@Global()
@Module({
  imports: [BullModule.registerQueue({ name: PUSH_QUEUE })],
  providers: [PushQueue],
  exports: [PushQueue],
})
export class PushModule {}
