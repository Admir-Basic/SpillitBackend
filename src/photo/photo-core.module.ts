import { Module } from '@nestjs/common';
import { AppConfigModule } from '../app-config/app-config.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { PhotoChallengeService } from './photo-challenge.service.js';

/**
 * Photo challenge lifecycle (PLAN §3.13) without coins: creation, removal, cleanup. Imported by the dispatcher
 * (API + worker), account / group deletion and the dashboard. Must not import EconomyModule (nor live in a file that
 * does) — EconomyModule imports DispatchModule, which imports this module.
 */
@Module({
  imports: [AppConfigModule, StorageModule],
  providers: [PhotoChallengeService],
  exports: [PhotoChallengeService],
})
export class PhotoCoreModule {}
