import { Module } from '@nestjs/common';
import { AppConfigModule } from '../app-config/app-config.module.js';
import { EconomyModule } from '../economy/economy.module.js';
import { PhotoCoreModule } from './photo-core.module.js';
import { PhotoCloseService } from './photo-close.service.js';

/** Worker side: closing (winner + coins through CoinsService); re-exports the lifecycle service for the cleanup job. */
@Module({
  imports: [AppConfigModule, EconomyModule, PhotoCoreModule],
  providers: [PhotoCloseService],
  exports: [PhotoCloseService, PhotoCoreModule],
})
export class PhotoWorkerModule {}
