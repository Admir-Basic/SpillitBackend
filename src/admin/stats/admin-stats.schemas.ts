import { z } from 'zod';

const STORES = ['APP_STORE', 'PLAY_STORE'] as const;
const PRODUCT_TYPES = ['COINS', 'PACK', 'PREMIUM_PROFILE', 'PREMIUM_GROUP'] as const;
const PURCHASE_STATUSES = ['COMPLETED', 'REFUNDED'] as const;
const PAID_WITH = ['COINS', 'IAP', 'FREE', 'PROMO'] as const;
export const COIN_REASONS = [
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
] as const;

export const AdminStore = z.enum(STORES).meta({ id: 'AdminStore' });
export const AdminProductType = z.enum(PRODUCT_TYPES).meta({ id: 'AdminProductType' });
export const AdminPurchaseStatus = z.enum(PURCHASE_STATUSES).meta({ id: 'AdminPurchaseStatus' });
export const AdminCoinReason = z.enum(COIN_REASONS).meta({ id: 'AdminCoinReason' });

/** Calendar day (UTC), "YYYY-MM-DD". */
const Day = z.iso.date();

// ───────────────────────────── Overview ─────────────────────────────

export const OverviewQuery = z.object({
  /** Length of the daily series (ending today, UTC). */
  days: z.coerce.number().int().min(7).max(180).default(30),
});
export type OverviewQuery = z.infer<typeof OverviewQuery>;

export const AdminOverviewTotals = z
  .object({
    /** Users that are not deleted. */
    users: z.number().int(),
    /** Distinct users seen (`lastSeenAt`) in the last 24 h / 7 days / 30 days. */
    dau: z.number().int(),
    wau: z.number().int(),
    mau: z.number().int(),
    newUsersToday: z.number().int(),
    /** Groups with ≥ 1 answer in the last 7 days. */
    activeGroups: z.number().int(),
    answersToday: z.number().int(),
    /** Tickets waiting for support (status OPEN). */
    openTickets: z.number().int(),
    /** USD: purchases made in the window minus refunds issued in it. null for roles without finance access. */
    revenueTodayUsd: z.number().nullable(),
    revenue30dUsd: z.number().nullable(),
  })
  .meta({ id: 'AdminOverviewTotals' });

export const AdminOverviewDay = z
  .object({
    date: Day,
    registrations: z.number().int(),
    answers: z.number().int(),
    /** Distinct users who answered that day. */
    activeUsers: z.number().int(),
    /** null for roles without finance access. */
    revenueUsd: z.number().nullable(),
  })
  .meta({ id: 'AdminOverviewDay' });

export const AdminRetentionCohort = z
  .object({
    /** Monday (UTC) of the cohort week. */
    week: Day,
    /** Users registered that week. */
    size: z.number().int(),
    /**
     * Share (0–1) of the cohort's users created on day X who answered on X+1 / X+7 / X+30.
     * Only users whose X+N day is already over-or-today count; null when nobody is eligible yet.
     */
    d1: z.number().nullable(),
    d7: z.number().nullable(),
    d30: z.number().nullable(),
  })
  .meta({ id: 'AdminRetentionCohort' });

export const AdminOverview = z
  .object({
    generatedAt: z.iso.datetime(),
    totals: AdminOverviewTotals,
    series: z.array(AdminOverviewDay),
    retention: z.array(AdminRetentionCohort),
  })
  .meta({ id: 'AdminOverview' });
export type AdminOverview = z.infer<typeof AdminOverview>;

// ───────────────────────────── Purchases stats ─────────────────────────────

/** Shared period filter: [from, to] inclusive UTC days; default = last 30 days. */
const Period = {
  from: Day.optional(),
  to: Day.optional(),
};

export const PurchaseStatsQuery = z.object({
  ...Period,
  granularity: z.enum(['day', 'week', 'month']).default('day'),
  /** Store fee used for the estimated net (0.15 small business / 0.30 standard). */
  fee: z.coerce.number().min(0).max(0.5).default(0.15),
});
export type PurchaseStatsQuery = z.infer<typeof PurchaseStatsQuery>;

const RevenueRow = {
  /** Sum of priceUsd of purchases made in the bucket (incl. ones refunded later). */
  grossUsd: z.number(),
  /** Sum of priceUsd of purchases refunded in the bucket. */
  refundsUsd: z.number(),
  /** gross − refunds. */
  netUsd: z.number(),
  /** net × (1 − fee). */
  estimatedNetUsd: z.number(),
  purchases: z.number().int(),
  refunds: z.number().int(),
};

export const AdminRevenuePeriod = z.object({ period: Day, ...RevenueRow }).meta({ id: 'AdminRevenuePeriod' });
export const AdminRevenueByStore = z.object({ store: AdminStore, ...RevenueRow }).meta({ id: 'AdminRevenueByStore' });
export const AdminRevenueByCountry = z
  .object({ country: z.string().nullable(), ...RevenueRow })
  .meta({ id: 'AdminRevenueByCountry' });
export const AdminRevenueByProduct = z
  .object({ productType: AdminProductType, ...RevenueRow })
  .meta({ id: 'AdminRevenueByProduct' });

export const AdminPackUnlocks = z
  .object({
    packId: z.uuid(),
    slug: z.string(),
    name: z.string(),
    emoji: z.string().nullable(),
    total: z.number().int(),
    byPaidWith: z.object({ COINS: z.number().int(), IAP: z.number().int(), FREE: z.number().int(), PROMO: z.number().int() }),
    /** Gross USD of direct IAP purchases of the pack in the period. */
    iapGrossUsd: z.number(),
  })
  .meta({ id: 'AdminPackUnlocks' });

export const AdminPurchaseStats = z
  .object({
    from: Day,
    to: Day,
    granularity: z.enum(['day', 'week', 'month']),
    fee: z.number(),
    summary: z
      .object({
        ...RevenueRow,
        /** Distinct users who answered or bought something in the period. */
        activeUsers: z.number().int(),
        payingUsers: z.number().int(),
        /** net / activeUsers */
        arpuUsd: z.number(),
        /** net / payingUsers */
        arppuUsd: z.number(),
        /** payingUsers / activeUsers (0–1). */
        payingShare: z.number(),
      })
      .meta({ id: 'AdminPurchaseSummary' }),
    byPeriod: z.array(AdminRevenuePeriod),
    byStore: z.array(AdminRevenueByStore),
    byCountry: z.array(AdminRevenueByCountry),
    byProductType: z.array(AdminRevenueByProduct),
    packs: z.array(AdminPackUnlocks),
  })
  .meta({ id: 'AdminPurchaseStats' });
export type AdminPurchaseStats = z.infer<typeof AdminPurchaseStats>;

// ───────────────────────────── Economy ─────────────────────────────

export const EconomyStatsQuery = z.object(Period);
export type EconomyStatsQuery = z.infer<typeof EconomyStatsQuery>;

export const AdminEconomyStats = z
  .object({
    from: Day,
    to: Day,
    totals: z.object({ issued: z.number().int(), spent: z.number().int(), net: z.number().int() }),
    /** Every CoinReason; issued = sum of positive amounts, spent = sum of |negative amounts|. */
    byReason: z.array(
      z.object({ reason: AdminCoinReason, issued: z.number().int(), spent: z.number().int(), transactions: z.number().int() }),
    ),
    balances: z.object({
      /** Average coinBalance of non-deleted users. */
      average: z.number(),
      total: z.number().int(),
      usersWithCoins: z.number().int(),
    }),
    topEarners: z.array(
      z.object({
        userId: z.uuid(),
        displayName: z.string().nullable(),
        totalCoinsEarned: z.number().int(),
        coinBalance: z.number().int(),
        isPremium: z.boolean(),
      }),
    ),
    rewardedAds: z.array(z.object({ date: Day, views: z.number().int(), coins: z.number().int() })),
    /** AI question generations in the period (PLAN §3.15): provider calls by outcome and the tokens they used. */
    ai: z
      .object({
        generations: z.number().int(),
        ok: z.number().int(),
        failed: z.number().int(),
        rejected: z.number().int(),
        inputTokens: z.number().int(),
        outputTokens: z.number().int(),
      })
      .optional(),
  })
  .meta({ id: 'AdminEconomyStats' });
export type AdminEconomyStats = z.infer<typeof AdminEconomyStats>;

// ───────────────────────────── Purchases table ─────────────────────────────

export const PurchaseListQuery = z.object({
  ...Period,
  status: AdminPurchaseStatus.optional(),
  store: AdminStore.optional(),
  productType: AdminProductType.optional(),
  userId: z.uuid().optional(),
  /** transactionId / productId contains. */
  q: z.string().trim().max(100).optional(),
  sort: z.enum(['createdAt_desc', 'createdAt_asc', 'priceUsd_desc', 'priceUsd_asc']).default('createdAt_desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export type PurchaseListQuery = z.infer<typeof PurchaseListQuery>;

export const PurchaseExportQuery = PurchaseListQuery.omit({ page: true, pageSize: true });
export type PurchaseExportQuery = z.infer<typeof PurchaseExportQuery>;

export const AdminPurchaseRow = z
  .object({
    id: z.uuid(),
    createdAt: z.iso.datetime(),
    userId: z.uuid(),
    userDisplayName: z.string().nullable(),
    groupId: z.uuid().nullable(),
    store: AdminStore,
    productId: z.string(),
    productType: AdminProductType,
    transactionId: z.string(),
    priceAmount: z.number().nullable(),
    currency: z.string().nullable(),
    priceUsd: z.number().nullable(),
    country: z.string().nullable(),
    status: AdminPurchaseStatus,
    refundedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'AdminPurchaseRow' });
export type AdminPurchaseRow = z.infer<typeof AdminPurchaseRow>;

export const AdminPurchasePage = z
  .object({
    items: z.array(AdminPurchaseRow),
    page: z.number().int(),
    pageSize: z.number().int(),
    total: z.number().int(),
  })
  .meta({ id: 'AdminPurchasePage' });
export type AdminPurchasePage = z.infer<typeof AdminPurchasePage>;

export const AdminPurchaseExport = z
  .object({ filename: z.string(), content: z.string(), rows: z.number().int() })
  .meta({ id: 'AdminPurchaseExport' });
export type AdminPurchaseExport = z.infer<typeof AdminPurchaseExport>;

export { PAID_WITH, PRODUCT_TYPES, STORES };
