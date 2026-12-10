import { Module } from '@nestjs/common';
import { GroupAccessService } from '../groups/group-access.service.js';
import { RecapsController } from './recaps.controller.js';
import { RecapsModule } from './recaps.module.js';
import { YearRecapsController } from './year-recaps.controller.js';

/** App routes /v1/groups/:id/recaps and /v1/groups/:id/year-recaps (API only — the worker imports RecapsModule). */
@Module({
  imports: [RecapsModule],
  controllers: [RecapsController, YearRecapsController],
  providers: [GroupAccessService],
})
export class RecapsApiModule {}
