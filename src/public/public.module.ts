import { Module } from '@nestjs/common';
import { AppConfigModule } from '../app-config/app-config.module.js';
import { PublicController } from './public.controller.js';
import { PublicService } from './public.service.js';

/** Public website endpoints (PLAN §11): invite preview, contact / deletion form. */
@Module({
  imports: [AppConfigModule],
  controllers: [PublicController],
  providers: [PublicService],
})
export class PublicModule {}
