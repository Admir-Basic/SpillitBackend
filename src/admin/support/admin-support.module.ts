import { Module } from '@nestjs/common';
import { AdminSupportController } from './admin-support.controller.js';
import { AdminSupportService } from './admin-support.service.js';
import { SupportController } from './support.controller.js';
import { SupportService } from './support.service.js';

/** Support inbox for admins + the app-side /v1/support endpoints, saved replies (PLAN §4.11, §10.6). */
@Module({
  controllers: [SupportController, AdminSupportController],
  providers: [SupportService, AdminSupportService],
})
export class AdminSupportModule {}
