import { Module } from '@nestjs/common';
import { AppConfigModule } from '../../app-config/app-config.module.js';
import { AdminBroadcastsController, AdminConfigController } from './admin-ops.controller.js';
import { AdminConfigService } from './admin-config.service.js';
import { AdminBroadcastsService } from './admin-broadcasts.service.js';
import { BroadcastsService } from './broadcasts.service.js';

/**
 * Push broadcasts + AppConfig editor (PLAN §10.8). Scheduled broadcasts are sent by the worker
 * (BroadcastsWorkerModule → BroadcastsService.sendDue every minute).
 */
@Module({
  imports: [AppConfigModule],
  controllers: [AdminConfigController, AdminBroadcastsController],
  providers: [AdminConfigService, AdminBroadcastsService, BroadcastsService],
})
export class AdminOpsModule {}
