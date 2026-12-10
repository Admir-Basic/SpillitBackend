import { Module } from '@nestjs/common';
import { AdminPurchasesController, AdminStatsController } from './admin-stats.controller.js';
import { AdminStatsService } from './admin-stats.service.js';
import { AdminPurchasesService } from './admin-purchases.service.js';

/** Overview KPIs + purchase/economy statistics and the purchases table (PLAN §10.1, §10.5). */
@Module({
  controllers: [AdminStatsController, AdminPurchasesController],
  providers: [AdminStatsService, AdminPurchasesService],
})
export class AdminStatsModule {}
