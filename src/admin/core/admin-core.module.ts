import { Global, Module } from '@nestjs/common';
import { AdminGuard, AdminTokens } from './admin-auth.js';
import { AdminAccountsController, AdminAuthController, AdminMeController } from './admin-core.controller.js';
import { AdminCoreService } from './admin-core.service.js';
import { AuditService } from './audit.service.js';

/** Admin auth + roles + audit log. Global so every admin feature module can use @Admin() and AuditService. */
@Global()
@Module({
  controllers: [AdminAuthController, AdminMeController, AdminAccountsController],
  providers: [AdminTokens, AdminGuard, AuditService, AdminCoreService],
  exports: [AdminTokens, AdminGuard, AuditService],
})
export class AdminCoreModule {}
