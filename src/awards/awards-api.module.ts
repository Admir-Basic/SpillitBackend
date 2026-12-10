import { Module } from '@nestjs/common';
import { AppConfigModule } from '../app-config/app-config.module.js';
import { GroupAccessService } from '../groups/group-access.service.js';
import { AwardsController, MemberCardController } from './awards.controller.js';
import { AwardsModule } from './awards.module.js';
import { MemberCardService } from './member-card.service.js';

/**
 * App routes /v1/groups/:id/awards and /v1/groups/:id/members/:userId/card (API only — the worker imports AwardsModule).
 */
@Module({
  imports: [AwardsModule, AppConfigModule],
  controllers: [AwardsController, MemberCardController],
  providers: [GroupAccessService, MemberCardService],
})
export class AwardsApiModule {}
