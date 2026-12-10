import { Module } from '@nestjs/common';
import { AppConfigController } from './app-config.controller.js';
import { AppConfigService } from './app-config.service.js';
import { AiClientModule } from '../ai/ai-client.module.js';

@Module({
  imports: [AiClientModule],
  controllers: [AppConfigController],
  providers: [AppConfigService],
  exports: [AppConfigService],
})
export class AppConfigModule {}
