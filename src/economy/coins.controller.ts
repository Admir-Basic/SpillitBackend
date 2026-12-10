import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { forbidden } from '../common/errors.js';
import { AdsService } from './ads.service.js';
import { PromoService } from './promo.service.js';
import { ReferralsService } from './referrals.service.js';
import {
  CoinBalance,
  CoinsSummary,
  CoinTransactionsQuery,
  CoinTransactionsResponse,
  PromoRedeemRequest,
  PromoRedeemResult,
  ReferralSummary,
  RewardedAdClaimRequest,
} from './economy.schemas.js';

@ApiTags('coins')
@ApiBearerAuth()
@Controller()
export class CoinsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ads: AdsService,
    private readonly promo: PromoService,
    private readonly referrals: ReferralsService,
  ) {}

  @Get('me/coins')
  @ApiOperation({ operationId: 'getMyCoins', summary: 'Coin balance, premium and today’s rewarded-video allowance' })
  @ApiOkResponse({ standardSchema: CoinsSummary })
  async summary(@CurrentUser() user: AuthUser): Promise<CoinsSummary> {
    const me = await this.prisma.user.findUniqueOrThrow({
      where: { id: user.userId },
      select: { coinBalance: true, isPremium: true },
    });
    return {
      balance: me.coinBalance,
      isPremium: me.isPremium,
      adRewardsLeftToday: await this.ads.leftToday(user.userId),
      adDevClaim: this.ads.devClaimAllowed(),
    };
  }

  @Get('me/coins/transactions')
  @ApiOperation({ operationId: 'listMyCoinTransactions', summary: 'Coin history, newest first' })
  @ApiOkResponse({ standardSchema: CoinTransactionsResponse })
  async transactions(
    @CurrentUser() user: AuthUser,
    @Query({ schema: CoinTransactionsQuery }) query: CoinTransactionsQuery,
  ): Promise<CoinTransactionsResponse> {
    const rows = await this.prisma.coinTransaction.findMany({
      where: { userId: user.userId, ...(query.before ? { id: { lt: query.before } } : {}) },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);
    return {
      items: page.map((t) => ({
        id: t.id,
        amount: t.amount,
        reason: t.reason,
        balanceAfter: t.balanceAfter,
        createdAt: t.createdAt.toISOString(),
      })),
      nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  @Post('coins/rewarded-ad')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'claimRewardedAd',
    summary: 'Test builds only (adDevClaim): claim a watched rewarded video. Production rewards come via AdMob SSV.',
  })
  @ApiOkResponse({ standardSchema: CoinBalance })
  async claimAd(@CurrentUser() user: AuthUser, @Body({ schema: RewardedAdClaimRequest }) body: RewardedAdClaimRequest): Promise<CoinBalance> {
    if (!this.ads.devClaimAllowed()) throw forbidden('FEATURE_DISABLED', 'Rewards are granted by AdMob SSV');
    const r = await this.ads.reward(user.userId, `dev:${user.userId}:${body.nonce}`);
    return { balance: r.balance, delta: r.delta };
  }

  @Post('promo/redeem')
  @HttpCode(200)
  @ApiOperation({ operationId: 'redeemPromoCode' })
  @ApiOkResponse({ standardSchema: PromoRedeemResult })
  redeem(@CurrentUser() user: AuthUser, @Body({ schema: PromoRedeemRequest }) body: PromoRedeemRequest): Promise<PromoRedeemResult> {
    return this.promo.redeem(user.userId, body);
  }

  @Get('me/referrals')
  @ApiOperation({ operationId: 'getMyReferrals', summary: 'My referral code and progress towards free premium' })
  @ApiOkResponse({ standardSchema: ReferralSummary })
  referralSummary(@CurrentUser() user: AuthUser): Promise<ReferralSummary> {
    return this.referrals.summary(user.userId);
  }
}
