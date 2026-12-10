import { Module } from '@nestjs/common';
import { AppConfigModule } from '../app-config/app-config.module.js';
import { EconomyModule } from '../economy/economy.module.js';
import { RevenueCatService } from './revenuecat.service.js';
import { WebhooksController } from './webhooks.controller.js';

@Module({
  imports: [AppConfigModule, EconomyModule],
  controllers: [WebhooksController],
  providers: [RevenueCatService],
})
export class WebhooksModule {}
