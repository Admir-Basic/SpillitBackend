import type { ConnectionOptions } from 'bullmq';
import { env } from '../config/env.js';

export const QUESTIONS_QUEUE = 'questions';
export const PUSH_QUEUE = 'push';

export const JOBS = {
  /** Every minute: fill today's slots (question of the day + one per active pack) for groups whose dailyTime passed. */
  dispatchDaily: 'dispatch-daily',
  /** Every 5 minutes: vote reminders and streak warnings. */
  reminders: 'reminders',
  /** Every hour: monthly recaps for groups whose 30-day period just ended (PLAN §3.4). */
  recaps: 'recaps',
  /** Every hour: weekly awards for groups where it is Sunday evening (or Monday, as catch-up) — PLAN §3.10. */
  weeklyAwards: 'weekly-awards',
  /** Every 5 minutes: cancel / finish stale quick games (PLAN §3.7). */
  quickStale: 'quick-stale',
  /** Every minute: close photo challenges whose time is up — winner + coins (PLAN §3.13). */
  photoClose: 'photo-close',
  /** Every hour: delete photos past `limits.photoRetentionDays` and photos of deleted groups. */
  photoCleanup: 'photo-cleanup',
  /** Send one localised push to a list of users (PushJob). */
  sendPush: 'send-push',
} as const;

export function redisConnection(): ConnectionOptions {
  const url = new URL(env().REDIS_URL);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    username: url.username || undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    tls: url.protocol === 'rediss:' ? {} : undefined,
    maxRetriesPerRequest: null,
  };
}
