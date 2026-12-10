import { Module } from '@nestjs/common';
import { AppConfigModule } from '../app-config/app-config.module.js';
import { AwardsService } from './awards.service.js';

/** AwardsService for the worker (hourly job), the admin API and the app API. Push + realtime come from global modules. */
@Module({
  imports: [AppConfigModule],
  providers: [AwardsService],
  exports: [AwardsService],
})
export class AwardsModule {}
