import { HttpException, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS } from './redis.constants.js';

/** Fixed-window rate limits in Redis (PLAN §9.5). Fails open if Redis is down. */
@Injectable()
export class RateLimitService {
  private readonly logger = new Logger(RateLimitService.name);

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  /** Throws 429 RATE_LIMITED once `limit` hits within `windowSec` are exceeded for `key`. */
  async hit(key: string, limit: number, windowSec: number): Promise<void> {
    let count: number;
    try {
      const k = `rl:${key}`;
      count = await this.redis.incr(k);
      if (count === 1) await this.redis.expire(k, windowSec);
    } catch (err) {
      this.logger.warn(`rate limit skipped: ${(err as Error).message}`);
      return;
    }
    if (count > limit) {
      throw new HttpException({ code: 'RATE_LIMITED', message: 'Too many requests, slow down' }, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  /** true the first time `key` is claimed within `ttlSec` (e.g. one nudge per question). */
  async once(key: string, ttlSec: number): Promise<boolean> {
    try {
      return (await this.redis.set(`once:${key}`, '1', 'EX', ttlSec, 'NX')) === 'OK';
    } catch (err) {
      this.logger.warn(`once() skipped: ${(err as Error).message}`);
      return true;
    }
  }

  /** Has `once(key)` already been claimed? (false if Redis is down) */
  async wasClaimed(key: string): Promise<boolean> {
    try {
      return (await this.redis.exists(`once:${key}`)) === 1;
    } catch {
      return false;
    }
  }
}
