import { Module } from '@nestjs/common';
import { EconomyModule } from '../economy/economy.module.js';
import { AppConfigModule } from '../app-config/app-config.module.js';
import { DispatchModule } from '../questions/dispatch.module.js';
import { QuestionsModule } from '../questions/questions.module.js';
import { PhotoCoreModule } from '../photo/photo-core.module.js';
import { GroupsController } from './groups.controller.js';
import { GroupsService } from './groups.service.js';

@Module({
  imports: [AppConfigModule, DispatchModule, QuestionsModule, EconomyModule, PhotoCoreModule],
  controllers: [GroupsController],
  providers: [GroupsService],
})
export class GroupsModule {}
