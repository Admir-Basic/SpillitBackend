import { z } from 'zod';
import { SUPPORTED_LOCALES } from '../common/i18n.js';
import { isValidTimeZone } from '../common/time.js';

export const LocaleSchema = z.enum(SUPPORTED_LOCALES).meta({ id: 'Locale' });
/** Request locales stay lenient (older apps may still send e.g. "de"); the backend normalizes them (unknown → en). */
export const LocaleInputSchema = z.string().min(2).max(16);
export const PlatformSchema = z.enum(['IOS', 'ANDROID', 'WEB']).meta({ id: 'Platform' });
export const TimeZoneSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(isValidTimeZone, { message: 'Unknown IANA time zone' });

export const Me = z
  .object({
    id: z.uuid(),
    displayName: z.string().nullable(),
    avatarUrl: z.string().nullable(),
    locale: LocaleSchema,
    timezone: z.string(),
    isAdult: z.boolean(),
    coinBalance: z.number().int(),
    isPremium: z.boolean(),
    referralCode: z.string(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'Me' });
export type Me = z.infer<typeof Me>;

export const UpdateMeRequest = z
  .object({
    displayName: z.string().trim().min(1).max(30).optional(),
    locale: LocaleInputSchema.optional(),
    timezone: TimeZoneSchema.optional(),
    /** Age gate "I'm 18+" (PLAN §4.1, §14.3). */
    isAdult: z.boolean().optional(),
  })
  .meta({ id: 'UpdateMeRequest' });
export type UpdateMeRequest = z.infer<typeof UpdateMeRequest>;

export const RegisterDeviceRequest = z
  .object({
    /** Expo push token (ExponentPushToken[...]); null when the user denied notifications. */
    pushToken: z.string().max(255).nullable(),
    appVersion: z.string().max(32).optional(),
    locale: LocaleInputSchema.optional(),
  })
  .meta({ id: 'RegisterDeviceRequest' });
export type RegisterDeviceRequest = z.infer<typeof RegisterDeviceRequest>;

export const OkResponse = z.object({ ok: z.literal(true) }).meta({ id: 'OkResponse' });
export type OkResponse = z.infer<typeof OkResponse>;
