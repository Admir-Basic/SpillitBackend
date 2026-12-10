import { Module } from '@nestjs/common';
import { AppConfigModule } from '../app-config/app-config.module.js';
import { DispatchModule } from '../questions/dispatch.module.js';
import { QuestionsModule } from '../questions/questions.module.js';
import { PacksModule } from '../packs/packs.module.js';
import { QuickController } from './quick.controller.js';
import { QuickGameService } from './quick-game.service.js';
import { QuickGuestController } from './quick-guest.controller.js';
import { QuickGuestService } from './quick-guest.service.js';
import { QuickScreenController } from './quick-screen.controller.js';
import { QuickStaleService } from './quick-stale.service.js';

/** Quick game API (PLAN §3.7): /v1/groups/:id/quick/* + guests on the web (§3.12): /v1/quick-guest/*. */
@Module({
  imports: [AppConfigModule, DispatchModule, QuestionsModule, PacksModule],
  controllers: [QuickController, QuickGuestController, QuickScreenController],
  providers: [QuickGameService, QuickGuestService],
})
export class QuickModule {}

/** Worker side: stale games (Prisma + RealtimeEmitter are global). */
@Module({
  providers: [QuickStaleService],
  exports: [QuickStaleService],
})
export class QuickWorkerModule {}
