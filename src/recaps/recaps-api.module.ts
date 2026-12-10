import { Module } from '@nestjs/common';
import { GroupAccessService } from '../groups/group-access.service.js';
import { RecapsController } from './recaps.controller.js';
import { RecapsModule } from './recaps.module.js';

/** App routes /v1/groups/:id/recaps (API only — the worker imports RecapsModule). */
@Module({
  imports: [RecapsModule],
  controllers: [RecapsController],
  providers: [GroupAccessService],
})
export class RecapsApiModule {}
