import { Module } from '@nestjs/common';
import { AppConfigModule } from '../app-config/app-config.module.js';
import { EconomyModule } from '../economy/economy.module.js';
import { DispatchModule } from './dispatch.module.js';
import { PredictionsModule } from './predictions.module.js';
import { GroupAccessService } from '../groups/group-access.service.js';
import { QuestionsController } from './questions.controller.js';
import { QuestionsService } from './questions.service.js';

@Module({
  imports: [AppConfigModule, EconomyModule, DispatchModule, PredictionsModule],
  controllers: [QuestionsController],
  providers: [QuestionsService, GroupAccessService],
  exports: [GroupAccessService, QuestionsService],
})
export class QuestionsModule {}
