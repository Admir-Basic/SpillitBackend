import { Module } from '@nestjs/common';
import { AppConfigModule } from '../app-config/app-config.module.js';
import { AccountDeletionService } from './account-deletion.service.js';
import { MeController } from './me.controller.js';
import { MeService } from './me.service.js';
import { PhotoCoreModule } from '../photo/photo-core.module.js';
import { WidgetController } from './widget.controller.js';
import { WidgetService } from './widget.service.js';

@Module({
  imports: [PhotoCoreModule, AppConfigModule],
  controllers: [MeController, WidgetController],
  providers: [MeService, AccountDeletionService, WidgetService],
  exports: [AccountDeletionService],
})
export class MeModule {}
