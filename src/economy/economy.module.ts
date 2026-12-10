import { Module } from '@nestjs/common';
import { AppConfigModule } from '../app-config/app-config.module.js';
import { DispatchModule } from '../questions/dispatch.module.js';
import { AdsService } from './ads.service.js';
import { CoinsController } from './coins.controller.js';
import { CoinsService } from './coins.service.js';
import { PackGrantService } from './pack-grant.service.js';
import { PremiumService } from './premium.service.js';
import { PromoService } from './promo.service.js';
import { ReferralsService } from './referrals.service.js';

/**
 * Economy core (PLAN §7): coin ledger, premium entitlements, referrals, pack grants, promo codes, rewarded ads.
 * Coins/packs/premium change ONLY here, in DB transactions with ledger rows and idempotency keys.
 */
@Module({
  imports: [AppConfigModule, DispatchModule],
  controllers: [CoinsController],
  providers: [CoinsService, PremiumService, ReferralsService, PackGrantService, PromoService, AdsService],
  exports: [CoinsService, PremiumService, ReferralsService, PackGrantService, AdsService],
})
export class EconomyModule {}
