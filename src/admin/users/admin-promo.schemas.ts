import { z } from 'zod';
import { AdminUserRef, PageQuery } from './admin-users.schemas.js';

// ───────────── Promo codes (PLAN §7.1, §10.8) ─────────────

export const AdminPromoCodesQuery = z.object({
  ...PageQuery,
  /** Part of the code. */
  q: z.string().trim().max(32).optional(),
  /** active = not expired and not fully used. */
  status: z.enum(['active', 'inactive']).optional(),
});
export type AdminPromoCodesQuery = z.infer<typeof AdminPromoCodesQuery>;

export const AdminPromoCode = z
  .object({
    id: z.uuid(),
    code: z.string(),
    coins: z.number().int().nullable(),
    pack: z.object({ id: z.uuid(), slug: z.string(), name: z.string() }).nullable(),
    premium: z.boolean(),
    maxUses: z.number().int(),
    usedCount: z.number().int(),
    expiresAt: z.iso.datetime().nullable(),
    active: z.boolean(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'AdminPromoCode' });
export type AdminPromoCode = z.infer<typeof AdminPromoCode>;

export const AdminPromoCodePage = z
  .object({ items: z.array(AdminPromoCode), total: z.number().int(), page: z.number().int(), pageSize: z.number().int() })
  .meta({ id: 'AdminPromoCodePage' });
export type AdminPromoCodePage = z.infer<typeof AdminPromoCodePage>;

export const AdminCreatePromoCodeRequest = z
  .object({
    /** Stored upper-case; the app redeems case-insensitively. */
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9_-]{3,32}$/, '3–32 characters: letters, digits, - and _'),
    coins: z.number().int().min(1).max(1_000_000).optional(),
    /** Pack the redeemer picks a group for. */
    packSlug: z.string().trim().min(1).max(64).optional(),
    premium: z.boolean().default(false),
    maxUses: z.number().int().min(1).max(10_000_000).default(1),
    expiresAt: z.iso.datetime().nullable().optional(),
  })
  .refine((v) => !!v.coins || !!v.packSlug || v.premium, { message: 'A code must give coins, a pack or premium' })
  .meta({ id: 'AdminCreatePromoCodeRequest' });
export type AdminCreatePromoCodeRequest = z.infer<typeof AdminCreatePromoCodeRequest>;

export const AdminUpdatePromoCodeRequest = z
  .object({
    maxUses: z.number().int().min(1).max(10_000_000).optional(),
    expiresAt: z.iso.datetime().nullable().optional(),
    /** false = expire now; true = clear a past expiry. */
    active: z.boolean().optional(),
  })
  .meta({ id: 'AdminUpdatePromoCodeRequest' });
export type AdminUpdatePromoCodeRequest = z.infer<typeof AdminUpdatePromoCodeRequest>;

export const AdminPromoRedemptionsQuery = z.object({ ...PageQuery });
export type AdminPromoRedemptionsQuery = z.infer<typeof AdminPromoRedemptionsQuery>;

export const AdminPromoRedemptionPage = z
  .object({
    items: z.array(z.object({ id: z.uuid(), user: AdminUserRef, createdAt: z.iso.datetime() })),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
  })
  .meta({ id: 'AdminPromoRedemptionPage' });
export type AdminPromoRedemptionPage = z.infer<typeof AdminPromoRedemptionPage>;
