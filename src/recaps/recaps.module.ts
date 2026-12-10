import { Module } from '@nestjs/common';
import { AppConfigModule } from '../app-config/app-config.module.js';
import { RecapService } from './recap.service.js';
import { YearRecapService } from './year-recap.service.js';

/**
 * RecapService (monthly) + YearRecapService (PLAN §3.16) for the worker (hourly job), the admin API and the app API.
 * Push comes from the global PushModule.
 */
@Module({
  imports: [AppConfigModule],
  providers: [RecapService, YearRecapService],
  exports: [RecapService, YearRecapService],
})
export class RecapsModule {}
