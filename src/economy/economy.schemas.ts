import { z } from 'zod';

export const CoinReasonSchema = z
  .enum([
    'FIRST_ANSWER_OF_DAY',
    'ANSWER',
    'REWARDED_AD',
    'REFERRAL',
    'STREAK_BONUS',
    'PROMO_CODE',
    'IAP_PURCHASE',
    'IAP_REFUND',
    'CUSTOM_QUESTION',
    'PACK_UNLOCK',
    'STREAK_SAVE',
    'ADMIN_ADJUSTMENT',
    'PREDICTION',
    'PHOTO_WIN',
    'AI_QUESTIONS',
  ])
  .meta({ id: 'CoinReason' });

export const CoinsSummary = z
  .object({
    balance: z.number().int(),
    isPremium: z.boolean(),
    /** Rewarded videos the user can still watch today (local day). */
    adRewardsLeftToday: z.number().int(),
    /** The app may claim ad rewards itself (test builds with Google test ad units). Otherwise AdMob SSV grants them. */
    adDevClaim: z.boolean(),
  })
  .meta({ id: 'CoinsSummary' });
export type CoinsSummary = z.infer<typeof CoinsSummary>;

export const CoinTransactionItem = z
  .object({
    id: z.uuid(),
    amount: z.number().int(),
    reason: CoinReasonSchema,
    balanceAfter: z.number().int(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'CoinTransactionItem' });

export const CoinTransactionsQuery = z.object({
  /** Cursor: id of the last item of the previous page. */
  before: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export type CoinTransactionsQuery = z.infer<typeof CoinTransactionsQuery>;

export const CoinTransactionsResponse = z
  .object({ items: z.array(CoinTransactionItem), nextCursor: z.uuid().nullable() })
  .meta({ id: 'CoinTransactionsResponse' });
export type CoinTransactionsResponse = z.infer<typeof CoinTransactionsResponse>;

export const CoinBalance = z
  .object({ balance: z.number().int(), delta: z.number().int() })
  .meta({ id: 'CoinBalance' });
export type CoinBalance = z.infer<typeof CoinBalance>;

export const RewardedAdClaimRequest = z
  .object({
    /** Unique per watched video (the app generates it) — the same nonce is rewarded once. */
    nonce: z.string().min(8).max(64),
  })
  .meta({ id: 'RewardedAdClaimRequest' });
export type RewardedAdClaimRequest = z.infer<typeof RewardedAdClaimRequest>;

export const PromoRedeemRequest = z
  .object({
    code: z.string().trim().min(3).max(32),
    /** Needed for codes that unlock a pack (the pack goes to this group). */
    groupId: z.uuid().optional(),
  })
  .meta({ id: 'PromoRedeemRequest' });
export type PromoRedeemRequest = z.infer<typeof PromoRedeemRequest>;

export const PromoRedeemResult = z
  .object({
    coins: z.number().int(),
    balance: z.number().int(),
    pack: z.object({ slug: z.string(), name: z.string(), groupId: z.uuid() }).nullable(),
    premium: z.boolean(),
  })
  .meta({ id: 'PromoRedeemResult' });
export type PromoRedeemResult = z.infer<typeof PromoRedeemResult>;

export const ReferralSummary = z
  .object({
    code: z.string(),
    /** Friends who joined with my link and voted at least once. */
    qualified: z.number().int(),
    /** Joined, haven't voted yet. */
    pending: z.number().int(),
    neededForPremium: z.number().int(),
  })
  .meta({ id: 'ReferralSummary' });
export type ReferralSummary = z.infer<typeof ReferralSummary>;
