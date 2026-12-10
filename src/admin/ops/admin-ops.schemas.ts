import { z } from 'zod';
import { AppConfigResponse } from '../../app-config/app-config.schemas.js';

// ───────────── AppConfig editor ─────────────

/** Top-level keys of GET /v1/config — one AppConfig row per overridden section. */
export const CONFIG_SECTIONS = Object.keys(AppConfigResponse.shape) as (keyof AppConfigResponse)[];
export const AdminConfigSection = z.enum(CONFIG_SECTIONS as [keyof AppConfigResponse, ...(keyof AppConfigResponse)[]]).meta({
  id: 'AdminConfigSection',
});
export type AdminConfigSection = z.infer<typeof AdminConfigSection>;

export const AdminConfigOverride = z
  .object({ section: z.string(), value: z.unknown(), updatedAt: z.iso.datetime() })
  .meta({ id: 'AdminConfigOverride' });

export const AdminConfigState = z
  .object({
    /** Built-in defaults (app-config.schemas.ts). */
    defaults: AppConfigResponse,
    /** Stored overrides (AppConfig rows). Object sections are merged key-by-key over the defaults. */
    overrides: z.array(AdminConfigOverride),
    /** What GET /v1/config serves right now. */
    effective: AppConfigResponse,
    sections: z.array(AdminConfigSection),
  })
  .meta({ id: 'AdminConfigState' });
export type AdminConfigState = z.infer<typeof AdminConfigState>;

export const UpdateConfigSectionRequest = z
  .object({
    /** Object sections: any subset of the section's keys (unknown keys rejected). Arrays/records: the full value. */
    value: z.unknown(),
  })
  .meta({ id: 'AdminUpdateConfigSectionRequest' });
export type UpdateConfigSectionRequest = z.infer<typeof UpdateConfigSectionRequest>;

// ───────────── Push broadcasts ─────────────

export const AdminBroadcastAudience = z
  .object({
    /** Users whose app language (normalised: en / bs) is this. */
    locale: z.enum(['en', 'bs']).optional(),
    /** Users with a push-enabled device on this platform. */
    platform: z.enum(['IOS', 'ANDROID']).optional(),
    /** true = premium profiles only, false = non-premium only. */
    premium: z.boolean().optional(),
    /** Not seen in the app for at least this many days. */
    inactiveDays: z.number().int().min(1).max(365).optional(),
  })
  .meta({ id: 'AdminBroadcastAudience' });
export type AdminBroadcastAudience = z.infer<typeof AdminBroadcastAudience>;

export const AdminBroadcast = z
  .object({
    id: z.uuid(),
    title: z.string(),
    body: z.string(),
    audience: AdminBroadcastAudience,
    /** DRAFT = no schedule (send with send-now), SCHEDULED = the worker sends it at scheduledAt, SENT. */
    status: z.enum(['DRAFT', 'SCHEDULED', 'SENT']),
    scheduledAt: z.iso.datetime().nullable(),
    sentAt: z.iso.datetime().nullable(),
    /** Recipients (users) the push was queued for. */
    sentCount: z.number().int(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'AdminBroadcast' });
export type AdminBroadcast = z.infer<typeof AdminBroadcast>;

export const AdminBroadcastPage = z
  .object({ items: z.array(AdminBroadcast), total: z.number().int(), page: z.number().int(), pageSize: z.number().int() })
  .meta({ id: 'AdminBroadcastPage' });
export type AdminBroadcastPage = z.infer<typeof AdminBroadcastPage>;

export const BroadcastListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  status: z.enum(['DRAFT', 'SCHEDULED', 'SENT']).optional(),
});
export type BroadcastListQuery = z.infer<typeof BroadcastListQuery>;

export const CreateBroadcastRequest = z
  .object({
    title: z.string().trim().min(1).max(65),
    body: z.string().trim().min(1).max(240),
    audience: AdminBroadcastAudience.default({}),
    /** Omit for a draft (send with send-now); otherwise the worker sends it once this time has passed. */
    scheduledAt: z.iso.datetime().optional(),
  })
  .meta({ id: 'AdminCreateBroadcastRequest' });
export type CreateBroadcastRequest = z.infer<typeof CreateBroadcastRequest>;

/** Edit an unsent broadcast. `scheduledAt: null` turns it back into a draft. */
export const UpdateBroadcastRequest = z
  .object({
    title: z.string().trim().min(1).max(65).optional(),
    body: z.string().trim().min(1).max(240).optional(),
    audience: AdminBroadcastAudience.optional(),
    scheduledAt: z.iso.datetime().nullable().optional(),
  })
  .meta({ id: 'AdminUpdateBroadcastRequest' });
export type UpdateBroadcastRequest = z.infer<typeof UpdateBroadcastRequest>;

export const BroadcastAudienceRequest = z
  .object({ audience: AdminBroadcastAudience.default({}) })
  .meta({ id: 'AdminBroadcastAudienceRequest' });
export type BroadcastAudienceRequest = z.infer<typeof BroadcastAudienceRequest>;

export const BroadcastAudienceCount = z.object({ count: z.number().int() }).meta({ id: 'AdminBroadcastAudienceCount' });
export type BroadcastAudienceCount = z.infer<typeof BroadcastAudienceCount>;
