import { z } from 'zod';
import {
  AdminAgeRating,
  AdminI18nList,
  AdminI18nText,
  AdminQuestionOption,
  AdminQuestionType,
  questionShape,
  QuestionFields,
} from './question-rules.js';
import { QuestionToneSchema } from '../../questions/tone.js';

const Slug = z
  .string()
  .trim()
  .min(2)
  .max(60)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'lower-case letters, digits and dashes');
const Emoji = z.string().trim().min(1).max(16);
const HexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/, '#RRGGBB');
/** `true` / `false` as query string (no transforms in query schemas — they must stay JSON-schema friendly). */
const BoolQuery = z.enum(['true', 'false']);
/** DAILY = daily slot pack; QUICK = quick game ("Party") pack, bought once per group (PLAN §3.7). */
const AdminPackMode = z.enum(['DAILY', 'QUICK']).meta({ id: 'AdminPackMode' });
const Page = z.coerce.number().int().min(1).default(1);
const PageSize = z.coerce.number().int().min(1).max(200).default(50);

export const ReorderRequest = z.object({ ids: z.array(z.uuid()).min(1).max(500) }).meta({ id: 'AdminReorderRequest' });
export type ReorderRequest = z.infer<typeof ReorderRequest>;

// ───────────── Sections ─────────────

export const AdminPackSection = z
  .object({
    id: z.uuid(),
    key: z.string(),
    name: AdminI18nText,
    emoji: z.string().nullable(),
    order: z.number().int(),
    isActive: z.boolean(),
    packsCount: z.number().int(),
  })
  .meta({ id: 'AdminPackSection' });
export type AdminPackSection = z.infer<typeof AdminPackSection>;

export const AdminPackSectionList = z.object({ items: z.array(AdminPackSection) }).meta({ id: 'AdminPackSectionList' });
export type AdminPackSectionList = z.infer<typeof AdminPackSectionList>;

export const CreatePackSectionRequest = z
  .object({ key: Slug, name: AdminI18nText, emoji: Emoji.nullish(), isActive: z.boolean().default(true) })
  .meta({ id: 'AdminCreatePackSectionRequest' });
export type CreatePackSectionRequest = z.infer<typeof CreatePackSectionRequest>;

export const UpdatePackSectionRequest = z
  .object({ key: Slug.optional(), name: AdminI18nText.optional(), emoji: Emoji.nullish(), isActive: z.boolean().optional() })
  .meta({ id: 'AdminUpdatePackSectionRequest' });
export type UpdatePackSectionRequest = z.infer<typeof UpdatePackSectionRequest>;

// ───────────── Packs ─────────────

export const AdminPackStats = z
  .object({
    questions: z.object({ active: z.number().int(), total: z.number().int() }),
    /** GroupPacks (unlocks) by how they were paid. */
    unlocks: z.object({
      total: z.number().int(),
      coins: z.number().int(),
      iap: z.number().int(),
      free: z.number().int(),
      promo: z.number().int(),
    }),
    /** Sum of completed IAP purchases of this pack (USD); null for roles without finance access. */
    revenueUsd: z.number().nullable(),
    /** Ratings of the pack's questions: 👍 share 0–1 (null = no ratings yet). */
    rating: z.object({ up: z.number().int(), down: z.number().int(), share: z.number().nullable() }),
  })
  .meta({ id: 'AdminPackStats' });
export type AdminPackStats = z.infer<typeof AdminPackStats>;

const SectionRef = z.object({ id: z.uuid(), key: z.string(), name: AdminI18nText }).nullable();

export const AdminPackListItem = z
  .object({
    id: z.uuid(),
    slug: z.string(),
    emoji: z.string().nullable(),
    name: AdminI18nText,
    section: SectionRef,
    priceCoins: z.number().int(),
    iapProductId: z.string().nullable(),
    ageRating: AdminAgeRating,
    mode: AdminPackMode,
    isSystem: z.boolean(),
    isActive: z.boolean(),
    isNew: z.boolean(),
    isOffer: z.boolean(),
    order: z.number().int(),
    stats: AdminPackStats,
  })
  .meta({ id: 'AdminPackListItem' });
export type AdminPackListItem = z.infer<typeof AdminPackListItem>;

export const AdminPackPage = z
  .object({ items: z.array(AdminPackListItem), total: z.number().int(), page: z.number().int(), pageSize: z.number().int() })
  .meta({ id: 'AdminPackPage' });
export type AdminPackPage = z.infer<typeof AdminPackPage>;

export const PackListQuery = z.object({
  page: Page,
  pageSize: PageSize,
  /** Search in slug and names. */
  q: z.string().trim().max(100).optional(),
  sectionId: z.uuid().optional(),
  active: BoolQuery.optional(),
  mode: z.enum(['DAILY', 'QUICK']).optional(),
  sort: z.enum(['order', 'name', 'unlocks', 'createdAt', '-createdAt']).default('order'),
});
export type PackListQuery = z.infer<typeof PackListQuery>;

export const AdminPackDetail = z
  .object({
    id: z.uuid(),
    slug: z.string(),
    sectionId: z.uuid().nullable(),
    section: SectionRef,
    name: AdminI18nText,
    subtitle: AdminI18nText.nullable(),
    description: AdminI18nText.nullable(),
    examples: AdminI18nList.nullable(),
    emoji: z.string().nullable(),
    iconUrl: z.string().nullable(),
    color: z.array(z.string()).nullable(),
    priceCoins: z.number().int(),
    iapProductId: z.string().nullable(),
    questionsPerPurchase: z.number().int(),
    dailyQuota: z.number().int(),
    ageRating: AdminAgeRating,
    minMembers: z.number().int(),
    mode: AdminPackMode,
    isSystem: z.boolean(),
    isNew: z.boolean(),
    isOffer: z.boolean(),
    offerEndsAt: z.iso.datetime().nullable(),
    isActive: z.boolean(),
    order: z.number().int(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    stats: AdminPackStats,
  })
  .meta({ id: 'AdminPackDetail' });
export type AdminPackDetail = z.infer<typeof AdminPackDetail>;

const packShape = {
  sectionId: z.uuid().nullable(),
  name: AdminI18nText,
  subtitle: AdminI18nText.nullable(),
  description: AdminI18nText.nullable(),
  /** Up to 3 example questions per locale (shown on the pack detail). */
  examples: AdminI18nList.nullable(),
  emoji: Emoji.nullable(),
  iconUrl: z.url().max(500).nullable(),
  /** Card gradient, e.g. ["#FF4F4F", "#FF9A3D"]. */
  color: z.array(HexColor).min(1).max(3).nullable(),
  priceCoins: z.number().int().min(0).max(1_000_000),
  iapProductId: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9_.]+$/, 'store product id')
    .nullable(),
  questionsPerPurchase: z.number().int().min(1).max(500),
  dailyQuota: z.number().int().min(1).max(10),
  ageRating: AdminAgeRating,
  minMembers: z.number().int().min(2).max(30),
  mode: AdminPackMode,
  isNew: z.boolean(),
  isOffer: z.boolean(),
  offerEndsAt: z.iso.datetime().nullable(),
  isActive: z.boolean(),
};

export const CreatePackRequest = z
  .object({
    slug: Slug,
    ...packShape,
    sectionId: packShape.sectionId.optional(),
    subtitle: packShape.subtitle.optional(),
    description: packShape.description.optional(),
    examples: packShape.examples.optional(),
    emoji: packShape.emoji.optional(),
    iconUrl: packShape.iconUrl.optional(),
    color: packShape.color.optional(),
    iapProductId: packShape.iapProductId.optional(),
    priceCoins: packShape.priceCoins.default(5000),
    questionsPerPurchase: packShape.questionsPerPurchase.default(15),
    dailyQuota: packShape.dailyQuota.default(1),
    ageRating: packShape.ageRating.default('ALL'),
    minMembers: packShape.minMembers.default(3),
    mode: packShape.mode.default('DAILY'),
    isNew: packShape.isNew.default(false),
    isOffer: packShape.isOffer.default(false),
    offerEndsAt: packShape.offerEndsAt.optional(),
    /** New packs start hidden until they have questions. */
    isActive: packShape.isActive.default(false),
  })
  .meta({ id: 'AdminCreatePackRequest' });
export type CreatePackRequest = z.infer<typeof CreatePackRequest>;

export const UpdatePackRequest = z
  .object({ slug: Slug, ...packShape })
  .partial()
  .meta({ id: 'AdminUpdatePackRequest' });
export type UpdatePackRequest = z.infer<typeof UpdatePackRequest>;

export const DeletePackResult = z
  .object({
    /** DELETED = never used, removed; DEACTIVATED = groups own it (or it is referenced), only hidden. */
    result: z.enum(['DELETED', 'DEACTIVATED']),
  })
  .meta({ id: 'AdminDeletePackResult' });
export type DeletePackResult = z.infer<typeof DeletePackResult>;

// ───────────── Questions ─────────────

export const AdminQuestion = z
  .object({
    id: z.uuid(),
    packId: z.uuid(),
    type: AdminQuestionType,
    text: AdminI18nText,
    options: z.array(AdminQuestionOption).nullable(),
    isAnonymous: z.boolean(),
    allowSelf: z.boolean(),
    minMembers: z.number().int(),
    ageRating: AdminAgeRating,
    /** MILD / NORMAL / SPICY (PLAN §5.4). */
    tone: QuestionToneSchema,
    tags: z.array(z.string()),
    weight: z.number(),
    ratingUp: z.number().int(),
    ratingDown: z.number().int(),
    /** 👍 share 0–1, null without ratings. */
    rating: z.number().nullable(),
    timesUsed: z.number().int(),
    isActive: z.boolean(),
    /** Pinned as question of the day for all groups on this date (YYYY-MM-DD). */
    pinnedFor: z.iso.date().nullable(),
    /** OPEN reports on group questions made from this template. */
    openReports: z.number().int(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'AdminQuestion' });
export type AdminQuestion = z.infer<typeof AdminQuestion>;

export const AdminQuestionPage = z
  .object({ items: z.array(AdminQuestion), total: z.number().int(), page: z.number().int(), pageSize: z.number().int() })
  .meta({ id: 'AdminQuestionPage' });
export type AdminQuestionPage = z.infer<typeof AdminQuestionPage>;

export const QuestionListQuery = z.object({
  page: Page,
  pageSize: PageSize,
  /** Search in all translations. */
  q: z.string().trim().max(100).optional(),
  type: AdminQuestionType.optional(),
  tone: QuestionToneSchema.optional(),
  active: BoolQuery.optional(),
  /** Only questions with OPEN reports. */
  reported: BoolQuery.optional(),
  sort: z.enum(['createdAt', '-createdAt', 'rating', '-rating', 'timesUsed', '-timesUsed', '-openReports']).default('createdAt'),
});
export type QuestionListQuery = z.infer<typeof QuestionListQuery>;

/** Search across all packs (dashboard "Questions" page). */
export const QuestionSearchQuery = QuestionListQuery.extend({
  packId: z.uuid().optional(),
  ageRating: AdminAgeRating.optional(),
});
export type QuestionSearchQuery = z.infer<typeof QuestionSearchQuery>;

export const AdminQuestionSearchItem = AdminQuestion.extend({
  pack: z.object({ id: z.uuid(), slug: z.string(), name: z.string(), emoji: z.string().nullable() }),
}).meta({ id: 'AdminQuestionSearchItem' });
export type AdminQuestionSearchItem = z.infer<typeof AdminQuestionSearchItem>;

export const AdminQuestionSearchPage = z
  .object({ items: z.array(AdminQuestionSearchItem), total: z.number().int(), page: z.number().int(), pageSize: z.number().int() })
  .meta({ id: 'AdminQuestionSearchPage' });
export type AdminQuestionSearchPage = z.infer<typeof AdminQuestionSearchPage>;

export const CreateQuestionRequest = QuestionFields.meta({ id: 'AdminCreateQuestionRequest' });
export type CreateQuestionRequest = z.infer<typeof CreateQuestionRequest>;

export const UpdateQuestionRequest = z.object(questionShape).partial().meta({ id: 'AdminUpdateQuestionRequest' });
export type UpdateQuestionRequest = z.infer<typeof UpdateQuestionRequest>;

export const DeleteQuestionResult = z
  .object({ result: z.enum(['DELETED', 'DEACTIVATED']) })
  .meta({ id: 'AdminDeleteQuestionResult' });
export type DeleteQuestionResult = z.infer<typeof DeleteQuestionResult>;

export const BulkQuestionsRequest = z
  .object({
    ids: z.array(z.uuid()).min(1).max(500),
    action: z.enum(['activate', 'deactivate', 'move']),
    /** Target pack for `move`. */
    packId: z.uuid().optional(),
  })
  .meta({ id: 'AdminBulkQuestionsRequest' });
export type BulkQuestionsRequest = z.infer<typeof BulkQuestionsRequest>;

export const BulkQuestionsResult = z.object({ updated: z.number().int() }).meta({ id: 'AdminBulkQuestionsResult' });
export type BulkQuestionsResult = z.infer<typeof BulkQuestionsResult>;

export const PreviewQuestionRequest = z
  .object({
    template: z.object({
      type: AdminQuestionType,
      text: AdminI18nText,
      options: z.array(AdminQuestionOption).max(4).nullish(),
      minMembers: z.number().int().min(2).max(30).nullish(),
    }),
    /** Fake members to render with (default 6). */
    memberCount: z.number().int().min(2).max(12).default(6),
  })
  .meta({ id: 'AdminPreviewQuestionRequest' });
export type PreviewQuestionRequest = z.infer<typeof PreviewQuestionRequest>;

export const AdminPreviewOption = z
  .object({
    key: z.string(),
    kind: z.enum(['member', 'option', 'team']),
    label: z.string(),
    emoji: z.string().nullable(),
  })
  .meta({ id: 'AdminPreviewOption' });

export const AdminQuestionPreview = z
  .object({
    /** Validation problems (same rules as save); rendering still happens when possible. */
    issues: z.array(z.object({ path: z.string(), message: z.string() })),
    members: z.array(z.string()),
    /** Rendered per locale (en, bs). Null when the template can't be rendered. */
    locales: z
      .record(z.string(), z.object({ text: z.string(), options: z.array(AdminPreviewOption) }))
      .nullable(),
  })
  .meta({ id: 'AdminQuestionPreview' });
export type AdminQuestionPreview = z.infer<typeof AdminQuestionPreview>;

// ───────────── Import / export ─────────────

export const ImportQuestionsRequest = z
  .object({
    format: z.enum(['json', 'csv']),
    /** CSV: type,text_en,text_bs,options (JSON),isAnonymous,minMembers,ageRating,weight,tone (tone optional, default NORMAL). JSON: array or { questions }. */
    content: z.string().min(1).max(2_000_000),
    dryRun: z.boolean().default(true),
  })
  .meta({ id: 'AdminImportQuestionsRequest' });
export type ImportQuestionsRequest = z.infer<typeof ImportQuestionsRequest>;

export const AdminImportRowError = z
  .object({ row: z.number().int(), path: z.string(), message: z.string() })
  .meta({ id: 'AdminImportRowError' });
export type AdminImportRowError = z.infer<typeof AdminImportRowError>;

export const AdminImportResult = z
  .object({
    dryRun: z.boolean(),
    /** Rows read. */
    total: z.number().int(),
    /** Rows without errors. */
    valid: z.number().int(),
    /** Valid rows whose English text already exists in the pack (or earlier in the file) — skipped. */
    duplicates: z.number().int(),
    /** Questions inserted (0 on a dry run or when there are errors). */
    created: z.number().int(),
    errors: z.array(AdminImportRowError),
  })
  .meta({ id: 'AdminImportResult' });
export type AdminImportResult = z.infer<typeof AdminImportResult>;

export const ExportQuestionsQuery = z.object({ format: z.enum(['json', 'csv']).default('csv') });
export type ExportQuestionsQuery = z.infer<typeof ExportQuestionsQuery>;

export const AdminExportFile = z
  .object({ filename: z.string(), contentType: z.string(), content: z.string(), count: z.number().int() })
  .meta({ id: 'AdminExportFile' });
export type AdminExportFile = z.infer<typeof AdminExportFile>;

// ───────────── Pinned questions ─────────────

export const PinnedQuery = z.object({
  /** YYYY-MM-DD, default today (UTC). */
  from: z.iso.date().optional(),
  /** YYYY-MM-DD, default from + 60 days; max range 400 days. */
  to: z.iso.date().optional(),
});
export type PinnedQuery = z.infer<typeof PinnedQuery>;

export const AdminPinnedQuestion = z
  .object({
    date: z.iso.date(),
    question: z.object({
      id: z.uuid(),
      packId: z.uuid(),
      packSlug: z.string(),
      type: AdminQuestionType,
      text: AdminI18nText,
      isActive: z.boolean(),
    }),
  })
  .meta({ id: 'AdminPinnedQuestion' });
export type AdminPinnedQuestion = z.infer<typeof AdminPinnedQuestion>;

export const AdminPinnedList = z.object({ items: z.array(AdminPinnedQuestion) }).meta({ id: 'AdminPinnedList' });
export type AdminPinnedList = z.infer<typeof AdminPinnedList>;

export const PinQuestionRequest = z.object({ templateId: z.uuid() }).meta({ id: 'AdminPinQuestionRequest' });
export type PinQuestionRequest = z.infer<typeof PinQuestionRequest>;

// ───────────── Banned words ─────────────

export const AdminLocale = z.enum(['en', 'bs']).meta({ id: 'AdminLocale' });

export const AdminBannedWord = z
  .object({ id: z.uuid(), locale: z.string(), word: z.string() })
  .meta({ id: 'AdminBannedWord' });
export type AdminBannedWord = z.infer<typeof AdminBannedWord>;

export const AdminBannedWordList = z.object({ items: z.array(AdminBannedWord) }).meta({ id: 'AdminBannedWordList' });
export type AdminBannedWordList = z.infer<typeof AdminBannedWordList>;

export const BannedWordsQuery = z.object({ locale: AdminLocale.optional(), q: z.string().trim().max(60).optional() });
export type BannedWordsQuery = z.infer<typeof BannedWordsQuery>;

export const AddBannedWordsRequest = z
  .object({
    locale: AdminLocale,
    /** Stored lower-case; existing words are skipped. A phrase (with spaces) matches as a substring. */
    words: z.array(z.string().trim().min(1).max(60)).min(1).max(500),
  })
  .meta({ id: 'AdminAddBannedWordsRequest' });
export type AddBannedWordsRequest = z.infer<typeof AddBannedWordsRequest>;

export const AddBannedWordsResult = z
  .object({ added: z.number().int(), items: z.array(AdminBannedWord) })
  .meta({ id: 'AdminAddBannedWordsResult' });
export type AddBannedWordsResult = z.infer<typeof AddBannedWordsResult>;
