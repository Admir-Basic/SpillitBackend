import { z } from 'zod';

export const PackLockSchema = z
  .enum(['AGE', 'MEMBERS', 'INACTIVE'])
  .meta({ id: 'PackLock', description: 'AGE = 18+ packs are off in the group · MEMBERS = needs more members · INACTIVE = group not active yet' });

/** Pack card in the Packs tab (PLAN §4.6), with its status for this group. */
export const PackCard = z
  .object({
    slug: z.string(),
    name: z.string(),
    subtitle: z.string().nullable(),
    emoji: z.string().nullable(),
    /** Uploaded icon image (dashboard); when set the app shows it instead of the emoji. */
    iconUrl: z.string().nullable().optional(),
    color: z.array(z.string()).nullable(),
    /** 0 = free (once per group). */
    priceCoins: z.number().int(),
    /** Store product for buying with money (RevenueCat); null = coins only. */
    iapProductId: z.string().nullable(),
    questionsPerPurchase: z.number().int(),
    ageRating: z.enum(['ALL', 'AGE_16', 'AGE_18']),
    minMembers: z.number().int(),
    isNew: z.boolean(),
    isOffer: z.boolean(),
    offerEndsAt: z.iso.datetime().nullable(),
    /** The group has bought it before. */
    owned: z.boolean(),
    /** Questions left in the currently active purchase (null = not active). */
    remaining: z.number().int().nullable(),
    lock: PackLockSchema.nullable(),
    /**
     * DAILY = questions arrive as a daily slot; QUICK = "Party" pack for quick games (PLAN §3.7): bought once per
     * group (`owned`), then played in quick rounds as often as you like — never a daily slot.
     */
    mode: z.enum(['DAILY', 'QUICK']).optional(),
  })
  .meta({ id: 'PackCard' });
export type PackCard = z.infer<typeof PackCard>;

export const ActiveGroupPack = z
  .object({
    groupPackId: z.uuid(),
    pack: PackCard,
    boughtBy: z.object({ userId: z.uuid(), nickname: z.string() }).nullable(),
    paidWith: z.enum(['COINS', 'IAP', 'FREE', 'PROMO']),
    boughtAt: z.iso.datetime(),
    totalQuestions: z.number().int(),
    remainingQuestions: z.number().int(),
  })
  .meta({ id: 'ActiveGroupPack' });
export type ActiveGroupPack = z.infer<typeof ActiveGroupPack>;

export const PackSectionView = z
  .object({ key: z.string(), name: z.string(), emoji: z.string().nullable(), packs: z.array(PackCard) })
  .meta({ id: 'PackSectionView' });

export const GroupPacksResponse = z
  .object({
    /** Bought daily packs, newest first ("Already played / active"). QUICK packs are not listed (see `owned`). */
    played: z.array(ActiveGroupPack),
    sections: z.array(PackSectionView),
    balance: z.number().int(),
  })
  .meta({ id: 'GroupPacksResponse' });
export type GroupPacksResponse = z.infer<typeof GroupPacksResponse>;

export const PackDetail = z
  .object({
    pack: PackCard,
    description: z.string().nullable(),
    /** 3 sample questions; placeholders are filled with names from this group. */
    examples: z.array(z.string()),
    /** Questions in the pack's pool (each purchase draws questionsPerPurchase of them). */
    poolSize: z.number().int(),
    balance: z.number().int(),
  })
  .meta({ id: 'PackDetail' });
export type PackDetail = z.infer<typeof PackDetail>;

export const UnlockPackRequest = z
  .object({
    /** Client-generated, reused on retry — the same key is charged once. */
    idempotencyKey: z.string().min(8).max(64),
  })
  .meta({ id: 'UnlockPackRequest' });
export type UnlockPackRequest = z.infer<typeof UnlockPackRequest>;

export const UnlockPackResult = z
  .object({
    groupPackId: z.uuid(),
    firstQuestionId: z.uuid().nullable(),
    balance: z.number().int(),
  })
  .meta({ id: 'UnlockPackResult' });
export type UnlockPackResult = z.infer<typeof UnlockPackResult>;
