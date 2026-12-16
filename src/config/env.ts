import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  /** Express "trust proxy": number of reverse-proxy hops in front of the API (0 = direct). Needed for per-IP limits. */
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

  JWT_ACCESS_SECRET: z.string().min(1).default('change-me-access'),
  /** jose duration string, e.g. "15m". */
  JWT_ACCESS_TTL: z.string().min(1).default('15m'),
  /** Admin dashboard tokens (separate secret/audience from app tokens). */
  ADMIN_JWT_SECRET: z.string().min(1).default('change-me-admin'),
  /** Dashboard access token; the dashboard renews it with the refresh token. */
  ADMIN_JWT_TTL: z.string().min(1).default('15m'),
  /** Dashboard refresh token: sliding, renewed on every use; an idle session ends after this many days. */
  ADMIN_REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(7),
  /** First OWNER account, created by the seed when no admin exists yet. */
  ADMIN_BOOTSTRAP_EMAIL: z.string().email().optional(),
  ADMIN_BOOTSTRAP_PASSWORD: z.string().min(10).optional(),
  JWT_REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(60),

  /** Base of invite links: `${INVITE_BASE_URL}/<inviteCode>`. */
  INVITE_BASE_URL: z.string().url().default('https://spillit.app/j'),

  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default('auto'),
  S3_BUCKET: z.string().default('spillit'),
  S3_ACCESS_KEY: z.string().optional(),
  S3_SECRET_KEY: z.string().optional(),
  /** Public base URL of the bucket (avatars are served from here). */
  S3_PUBLIC_URL: z.string().optional(),

  /** Chat GIF search proxy (PLAN §9.4). Without a key the GIF button is hidden. */
  GIF_PROVIDER: z.enum(['klipy', 'giphy', 'tenor']).default('klipy'),
  GIF_API_KEY: z.string().optional(),

  /** RevenueCat webhook: the exact Authorization header value set in the RevenueCat dashboard. Unset = webhook off. */
  REVENUECAT_WEBHOOK_AUTH: z.string().optional(),
  /** AdMob server-side verification public keys (rewarded ads). */
  ADMOB_SSV_KEYS_URL: z.string().url().default('https://www.gstatic.com/admob/reward/verifier-keys.json'),
  /** Test builds use Google's test ad units, which never call SSV: let the app claim the reward itself. Never in production. */
  ADS_DEV_REWARDS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  /** "Pitanja o vašoj ekipi" (PLAN §3.15): Anthropic API key. Unset = feature off (`features.aiQuestions = false`). */
  ANTHROPIC_API_KEY: z.string().optional(),
  AI_MODEL: z.string().min(1).default('claude-opus-5-5'),

  EXPO_ACCESS_TOKEN: z.string().optional(),
  SENTRY_DSN: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

let cached: Env | undefined;

/** Validated process env. Throws with a readable message on invalid config. */
export function env(): Env {
  if (cached) return cached;
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(parsed.error)}`);
  }
  cached = parsed.data;
  return cached;
}
