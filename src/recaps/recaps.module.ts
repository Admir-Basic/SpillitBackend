import { Module } from '@nestjs/common';
import { RecapService } from './recap.service.js';

/** RecapService for the worker (hourly job), the admin API and the app API. Push comes from the global PushModule. */
@Module({
  providers: [RecapService],
  exports: [RecapService],
})
export class RecapsModule {}
