import { Body, Controller, Get, Headers, HttpCode, Logger, Post, Req } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { timingSafeEqual } from 'node:crypto';
import { Public } from '../auth/decorators.js';
import { env } from '../config/env.js';
import { forbidden, unauthorized } from '../common/errors.js';
import { AdsService } from '../economy/ads.service.js';
import { RevenueCatService, type RevenueCatEvent } from './revenuecat.service.js';

/** Server-to-server callbacks (PLAN §9.4). Not part of the app contract. */
@ApiExcludeController()
@Controller('webhooks')
export class WebhooksController {
  private readonly logger = new Logger(WebhooksController.name);

  constructor(
    private readonly revenueCat: RevenueCatService,
    private readonly ads: AdsService,
  ) {}

  @Public()
  @Post('revenuecat')
  @HttpCode(200)
  async revenuecat(@Headers('authorization') auth: string | undefined, @Body() body: { event?: RevenueCatEvent }) {
    const secret = env().REVENUECAT_WEBHOOK_AUTH;
    if (!secret) throw forbidden('FEATURE_DISABLED', 'RevenueCat webhook is not configured');
    if (!auth || !safeEqual(auth, secret)) throw unauthorized('UNAUTHORIZED', 'Bad webhook authorization');
    if (!body?.event?.id || !body.event.type) return { status: 'ignored' };
    return this.revenueCat.handle(body.event);
  }

  /** AdMob rewarded-ad server-side verification: GET with signed query params (user_id, transaction_id, …). */
  @Public()
  @Get('admob-ssv')
  @HttpCode(200)
  async admobSsv(@Req() req: { url: string }) {
    const query = req.url.split('?')[1] ?? '';
    if (!(await this.ads.verifySsv(query))) throw unauthorized('UNAUTHORIZED', 'Bad SSV signature');
    const params = new URLSearchParams(query);
    const userId = params.get('user_id');
    const transactionId = params.get('transaction_id');
    // AdMob's "verify URL" check sends no user — answer 200 so the callback can be saved in the AdMob console.
    if (!userId || !transactionId) return { status: 'ok' };
    try {
      await this.ads.reward(userId, transactionId);
    } catch (err) {
      // Daily limit / unknown user: acknowledge so AdMob doesn't retry forever.
      this.logger.warn(`SSV reward not granted: ${(err as Error).message}`);
    }
    return { status: 'ok' };
  }
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
