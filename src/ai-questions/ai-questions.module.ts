import { Module } from '@nestjs/common';
import { AiClientModule } from '../ai/ai-client.module.js';
import { AppConfigModule } from '../app-config/app-config.module.js';
import { EconomyModule } from '../economy/economy.module.js';
import { DispatchModule } from '../questions/dispatch.module.js';
import { QuestionsModule } from '../questions/questions.module.js';
import { AiQuestionsController } from './ai-questions.controller.js';
import { AiQuestionsService } from './ai-questions.service.js';

/** "Pitanja o vašoj ekipi (AI)" — PLAN §3.15. */
@Module({
  imports: [AiClientModule, AppConfigModule, EconomyModule, DispatchModule, QuestionsModule],
  controllers: [AiQuestionsController],
  providers: [AiQuestionsService],
})
export class AiQuestionsModule {}
