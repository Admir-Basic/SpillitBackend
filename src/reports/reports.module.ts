import { Module } from '@nestjs/common';
import { QuestionsModule } from '../questions/questions.module.js';
import { ReportsController } from './reports.controller.js';
import { ReportsService } from './reports.service.js';

@Module({
  imports: [QuestionsModule],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
