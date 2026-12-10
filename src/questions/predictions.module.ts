import { Module } from '@nestjs/common';
import { AppConfigModule } from '../app-config/app-config.module.js';
import { CoinsService } from '../economy/coins.service.js';
import { PredictionsService } from './predictions.service.js';

/**
 * Prediction settlement (PLAN §3.9) for the worker (every minute) and the API (tests, admin tools).
 * CoinsService is stateless, so it is provided here directly instead of pulling the whole EconomyModule (controllers,
 * ads, promo …) into the worker.
 */
@Module({
  imports: [AppConfigModule],
  providers: [CoinsService, PredictionsService],
  exports: [PredictionsService],
})
export class PredictionsModule {}
