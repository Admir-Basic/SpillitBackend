import { Module } from '@nestjs/common';
import { AdminCoreModule } from './core/admin-core.module.js';
import { AdminUsersModule } from './users/admin-users.module.js';
import { AdminContentModule } from './content/admin-content.module.js';
import { AdminStatsModule } from './stats/admin-stats.module.js';
import { AdminSupportModule } from './support/admin-support.module.js';
import { AdminOpsModule } from './ops/admin-ops.module.js';

/** Admin dashboard API under /v1/admin/* (PLAN §10). Auth/roles/audit live in AdminCoreModule (@Admin(), AuditService). */
@Module({
  imports: [AdminCoreModule, AdminUsersModule, AdminContentModule, AdminStatsModule, AdminSupportModule, AdminOpsModule],
})
export class AdminModule {}
