import { z } from 'zod';

// ───────────── Shared (users / groups / moderation / promo) ─────────────

/** Table paging for the dashboard (TanStack Table): page is 1-based. */
export const PageQuery = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
};
/** Boolean query filter as a string — `?premium=true`. */
export const BoolQuery = z.enum(['true', 'false']);
export const SortOrder = z.enum(['asc', 'desc']).default('desc');

export const AdminPlatform = z.enum(['IOS', 'ANDROID', 'WEB']).meta({ id: 'AdminPlatform' });
export const AdminUserStatus = z.enum(['active', 'banned', 'deleted']).meta({ id: 'AdminUserStatus' });
export type AdminUserStatus = z.infer<typeof AdminUserStatus>;

export const AdminUserRef = z
  .object({ id: z.uuid(), displayName: z.string().nullable() })
  .meta({ id: 'AdminUserRef' });
export type AdminUserRef = z.infer<typeof AdminUserRef>;

export const AdminOk = z.object({ ok: z.literal(true) }).meta({ id: 'AdminOk' });
export type AdminOk = z.infer<typeof AdminOk>;

/** Short report row used in user / group details. */
export const AdminReportBrief = z
  .object({
    id: z.uuid(),
    targetType: z.enum(['USER', 'MESSAGE', 'QUESTION', 'GROUP', 'PHOTO', 'ANSWER']),
    targetId: z.string(),
    reason: z.string(),
    status: z.enum(['OPEN', 'ACTIONED', 'DISMISSED']),
    reporter: AdminUserRef,
    createdAt: z.iso.datetime(),
    resolvedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'AdminReportBrief' });
export type AdminReportBrief = z.infer<typeof AdminReportBrief>;

// ───────────── Users (PLAN §10.2) ─────────────

export const AdminUsersQuery = z.object({
  ...PageQuery,
  /** id (exact), display name, referral code, or a group nickname. */
  q: z.string().trim().max(100).optional(),
  status: AdminUserStatus.optional(),
  premium: BoolQuery.optional(),
  platform: AdminPlatform.optional(),
  sort: z.enum(['createdAt', 'lastSeenAt', 'coinBalance']).default('createdAt'),
  order: SortOrder,
});
export type AdminUsersQuery = z.infer<typeof AdminUsersQuery>;

export const AdminUserRow = z
  .object({
    id: z.uuid(),
    displayName: z.string().nullable(),
    /** A few nicknames from the user's groups. */
    nicknames: z.array(z.string()),
    platforms: z.array(AdminPlatform),
    locale: z.string(),
    createdAt: z.iso.datetime(),
    lastSeenAt: z.iso.datetime().nullable(),
    groupsCount: z.number().int(),
    coinBalance: z.number().int(),
    isPremium: z.boolean(),
    /** Sum of completed purchases in USD — null for roles without finance access. */
    totalSpentUsd: z.number().nullable(),
    status: AdminUserStatus,
  })
  .meta({ id: 'AdminUserRow' });
export type AdminUserRow = z.infer<typeof AdminUserRow>;

export const AdminUserPage = z
  .object({ items: z.array(AdminUserRow), total: z.number().int(), page: z.number().int(), pageSize: z.number().int() })
  .meta({ id: 'AdminUserPage' });
export type AdminUserPage = z.infer<typeof AdminUserPage>;

export const AdminPurchase = z
  .object({
    id: z.uuid(),
    store: z.enum(['APP_STORE', 'PLAY_STORE']),
    productId: z.string(),
    productType: z.enum(['COINS', 'PACK', 'PREMIUM_PROFILE', 'PREMIUM_GROUP']),
    groupId: z.uuid().nullable(),
    priceAmount: z.number().nullable(),
    currency: z.string().nullable(),
    priceUsd: z.number().nullable(),
    country: z.string().nullable(),
    status: z.enum(['COMPLETED', 'REFUNDED']),
    createdAt: z.iso.datetime(),
    refundedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'AdminPurchase' });
export type AdminPurchase = z.infer<typeof AdminPurchase>;

export const AdminUserDetail = z
  .object({
    profile: z.object({
      id: z.uuid(),
      displayName: z.string().nullable(),
      avatarUrl: z.string().nullable(),
      locale: z.string(),
      timezone: z.string(),
      isAdult: z.boolean(),
      coinBalance: z.number().int(),
      totalCoinsEarned: z.number().int(),
      isPremium: z.boolean(),
      premiumSource: z.enum(['IAP', 'REFERRAL', 'PROMO', 'ADMIN']).nullable(),
      referralCode: z.string(),
      linkedProviders: z.array(z.enum(['APPLE', 'GOOGLE'])),
      createdAt: z.iso.datetime(),
      lastSeenAt: z.iso.datetime().nullable(),
      bannedAt: z.iso.datetime().nullable(),
      deletedAt: z.iso.datetime().nullable(),
      status: AdminUserStatus,
    }),
    /** null for roles without finance access. */
    totalSpentUsd: z.number().nullable(),
    devices: z.array(
      z.object({
        id: z.uuid(),
        platform: AdminPlatform,
        appVersion: z.string().nullable(),
        locale: z.string().nullable(),
        hasPushToken: z.boolean(),
        createdAt: z.iso.datetime(),
        lastSeenAt: z.iso.datetime(),
      }),
    ),
    groups: z.array(
      z.object({
        id: z.uuid(),
        name: z.string(),
        nickname: z.string(),
        role: z.enum(['ADMIN', 'MEMBER']),
        streak: z.number().int(),
        bestStreak: z.number().int(),
        joinedAt: z.iso.datetime(),
        leftAt: z.iso.datetime().nullable(),
        groupDeleted: z.boolean(),
      }),
    ),
    entitlements: z.array(
      z.object({
        id: z.uuid(),
        type: z.enum(['PREMIUM_PROFILE', 'PREMIUM_GROUP']),
        source: z.enum(['IAP', 'REFERRAL', 'PROMO', 'ADMIN']),
        groupId: z.uuid().nullable(),
        grantedAt: z.iso.datetime(),
        revokedAt: z.iso.datetime().nullable(),
      }),
    ),
    /** Last 50 coin transactions. */
    coinLedger: z.array(
      z.object({
        id: z.uuid(),
        amount: z.number().int(),
        reason: z.string(),
        refType: z.string().nullable(),
        refId: z.string().nullable(),
        balanceAfter: z.number().int(),
        createdAt: z.iso.datetime(),
      }),
    ),
    /** null for roles without finance access. */
    purchases: z.array(AdminPurchase).nullable(),
    tickets: z.array(
      z.object({
        id: z.uuid(),
        subject: z.string(),
        category: z.string(),
        status: z.enum(['OPEN', 'PENDING_USER', 'RESOLVED', 'CLOSED']),
        createdAt: z.iso.datetime(),
        lastMessageAt: z.iso.datetime(),
      }),
    ),
    reportsBy: z.array(AdminReportBrief),
    /** Reports on the user or on their messages. */
    reportsAgainst: z.array(AdminReportBrief),
    referrals: z.object({
      invitedBy: AdminUserRef.nullable(),
      invited: z.array(
        z.object({
          user: AdminUserRef,
          createdAt: z.iso.datetime(),
          qualifiedAt: z.iso.datetime().nullable(),
          rewardedAt: z.iso.datetime().nullable(),
        }),
      ),
    }),
  })
  .meta({ id: 'AdminUserDetail' });
export type AdminUserDetail = z.infer<typeof AdminUserDetail>;

export const AdminAdjustCoinsRequest = z
  .object({
    /** + adds, − removes. */
    amount: z
      .number()
      .int()
      .min(-1_000_000)
      .max(1_000_000)
      .refine((v) => v !== 0, 'amount must not be 0'),
    reason: z.string().trim().min(3).max(300),
    /** Client-generated (one per dialog submit) — a retried request changes coins only once. */
    idempotencyKey: z.string().trim().min(8).max(100),
    /** Removing more than the balance fails with INSUFFICIENT_COINS unless this is true. */
    allowNegative: z.boolean().optional(),
  })
  .meta({ id: 'AdminAdjustCoinsRequest' });
export type AdminAdjustCoinsRequest = z.infer<typeof AdminAdjustCoinsRequest>;

export const AdminCoinsResult = z
  .object({ balance: z.number().int(), delta: z.number().int(), applied: z.boolean() })
  .meta({ id: 'AdminCoinsResult' });
export type AdminCoinsResult = z.infer<typeof AdminCoinsResult>;

export const AdminSetPremiumRequest = z.object({ grant: z.boolean() }).meta({ id: 'AdminSetPremiumRequest' });
export type AdminSetPremiumRequest = z.infer<typeof AdminSetPremiumRequest>;

export const AdminBanRequest = z.object({ reason: z.string().trim().min(3).max(500) }).meta({ id: 'AdminBanRequest' });
export type AdminBanRequest = z.infer<typeof AdminBanRequest>;

export const AdminUserPushRequest = z
  .object({ title: z.string().trim().min(1).max(80), body: z.string().trim().min(1).max(300) })
  .meta({ id: 'AdminUserPushRequest' });
export type AdminUserPushRequest = z.infer<typeof AdminUserPushRequest>;
