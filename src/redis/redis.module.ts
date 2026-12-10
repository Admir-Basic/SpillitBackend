import { Global, Inject, Injectable, Module, type OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { RateLimitService } from './rate-limit.service.js';

import { REDIS } from './redis.constants.js';

export { REDIS };

/** Shared ioredis client (rate limits, Socket.IO emitter). Connects lazily so preview/contract builds need no Redis. */
@Injectable()
class RedisCloser implements OnModuleDestroy {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}
  async onModuleDestroy(): Promise<void> {
    if (this.redis.status !== 'end' && this.redis.status !== 'wait') await this.redis.quit().catch(() => undefined);
  }
}

@Global()
@Module({
  providers: [
    { provide: REDIS, useFactory: () => new Redis(env().REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 3 }) },
    RedisCloser,
    RateLimitService,
  ],
  exports: [REDIS, RateLimitService],
})
export class RedisModule {}
