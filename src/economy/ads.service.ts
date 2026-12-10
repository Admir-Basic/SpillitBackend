import { createVerify } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { env } from '../config/env.js';
import { conflict } from '../common/errors.js';
import { CoinsService, type CoinResult } from './coins.service.js';

interface VerifierKey {
  keyId: number;
  pem: string;
}

/**
 * Rewarded videos (PLAN §7.4): +rewards.rewardedAd coins, rewards.rewardedAdPerDay per local day.
 * Production: AdMob calls GET /webhooks/admob-ssv (signed); the app sets `serverSideVerificationOptions.userId`.
 * Test builds (ADS_DEV_REWARDS=true, never production): the app claims with a nonce after the video.
 */
@Injectable()
export class AdsService {
  private readonly logger = new Logger(AdsService.name);
  private keys: { at: number; list: VerifierKey[] } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly coins: CoinsService,
  ) {}

  devClaimAllowed(): boolean {
    return env().ADS_DEV_REWARDS && env().NODE_ENV !== 'production';
  }

  async leftToday(userId: string): Promise<number> {
    const { rewards } = await this.config.getPublicConfig();
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { timezone: true } });
    const used = await this.coins.countToday(userId, 'REWARDED_AD', user.timezone);
    return Math.max(0, rewards.rewardedAdPerDay - used);
  }

  /** Grants one rewarded-ad reward (idempotent per transaction/nonce). */
  async reward(userId: string, transactionId: string): Promise<CoinResult> {
    const { rewards } = await this.config.getPublicConfig();
    const already = await this.prisma.coinTransaction.findUnique({
      where: { idempotencyKey: `ad:${transactionId}` },
      select: { balanceAfter: true },
    });
    if (already) return { balance: already.balanceAfter, applied: false, delta: 0 };
    if ((await this.leftToday(userId)) <= 0) throw conflict('AD_LIMIT_REACHED', 'No more rewarded videos today');
    return this.coins.applyNow({
      userId,
      amount: rewards.rewardedAd,
      reason: 'REWARDED_AD',
      refType: 'ad',
      refId: transactionId,
      idempotencyKey: `ad:${transactionId}`,
    });
  }

  /**
   * AdMob SSV: the signed part is the query string before `&signature=`; signature (base64url, DER ECDSA/SHA-256)
   * and key_id are the last two params. Keys: ADMOB_SSV_KEYS_URL (cached 24 h).
   */
  async verifySsv(rawQuery: string): Promise<boolean> {
    const at = rawQuery.indexOf('&signature=');
    if (at < 0) return false;
    const message = rawQuery.slice(0, at);
    const params = new URLSearchParams(rawQuery.slice(at + 1));
    const signature = params.get('signature');
    const keyId = Number(params.get('key_id'));
    if (!signature || !Number.isFinite(keyId)) return false;
    const key = (await this.verifierKeys()).find((k) => k.keyId === keyId);
    if (!key) return false;
    const verify = createVerify('SHA256');
    verify.update(message);
    return verify.verify(key.pem, Buffer.from(signature, 'base64url'));
  }

  private async verifierKeys(): Promise<VerifierKey[]> {
    if (this.keys && Date.now() - this.keys.at < 86_400_000) return this.keys.list;
    try {
      const res = await fetch(env().ADMOB_SSV_KEYS_URL);
      const body = (await res.json()) as { keys: { keyId: number; pem: string }[] };
      this.keys = { at: Date.now(), list: body.keys.map((k) => ({ keyId: k.keyId, pem: k.pem })) };
    } catch (err) {
      this.logger.warn(`AdMob keys fetch failed: ${(err as Error).message}`);
    }
    return this.keys?.list ?? [];
  }
}
