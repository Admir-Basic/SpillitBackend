import { Module } from '@nestjs/common';
import { AccountDeletionService } from './account-deletion.service.js';
import { MeController } from './me.controller.js';
import { MeService } from './me.service.js';
import { PhotoCoreModule } from '../photo/photo-core.module.js';

@Module({
  imports: [PhotoCoreModule],
  controllers: [MeController],
  providers: [MeService, AccountDeletionService],
  exports: [AccountDeletionService],
})
export class MeModule {}
