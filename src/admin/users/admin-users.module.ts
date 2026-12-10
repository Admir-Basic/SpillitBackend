import { Module } from '@nestjs/common';
import { AppConfigModule } from '../../app-config/app-config.module.js';
import { EconomyModule } from '../../economy/economy.module.js';
import { MeModule } from '../../me/me.module.js';
import { RecapsModule } from '../../recaps/recaps.module.js';
import { AwardsModule } from '../../awards/awards.module.js';
import { PhotoCoreModule } from '../../photo/photo-core.module.js';
import { AdminGroupsController } from './admin-groups.controller.js';
import { AdminGroupsService } from './admin-groups.service.js';
import { AdminYearRecapController } from './admin-year-recap.controller.js';
import { AdminModerationController } from './admin-moderation.controller.js';
import { AdminModerationService } from './admin-moderation.service.js';
import { AdminPromoController } from './admin-promo.controller.js';
import { AdminPromoService } from './admin-promo.service.js';
import { AdminUsersController } from './admin-users.controller.js';
import { AdminUsersService } from './admin-users.service.js';

/** Users + groups (PLAN §10.2, §10.3), moderation (§10.7), promo codes (§10.8). */
@Module({
  imports: [AppConfigModule, EconomyModule, MeModule, RecapsModule, AwardsModule, PhotoCoreModule],
  controllers: [AdminUsersController, AdminGroupsController, AdminYearRecapController, AdminModerationController, AdminPromoController],
  providers: [AdminUsersService, AdminGroupsService, AdminModerationService, AdminPromoService],
  exports: [AdminUsersService, AdminGroupsService],
})
export class AdminUsersModule {}
