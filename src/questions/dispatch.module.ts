import { Module } from '@nestjs/common';
import { AppConfigModule } from '../app-config/app-config.module.js';
import { PhotoCoreModule } from '../photo/photo-core.module.js';
import { DispatchService } from './dispatch.service.js';
import { RemindersService } from './reminders.service.js';

/** Slot dispatcher + reminders, shared by the API (first question of a new group) and the worker (every minute). */
@Module({
  imports: [AppConfigModule, PhotoCoreModule],
  providers: [DispatchService, RemindersService],
  exports: [DispatchService, RemindersService],
})
export class DispatchModule {}
