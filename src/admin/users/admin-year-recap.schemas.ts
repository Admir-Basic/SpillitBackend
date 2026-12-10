import { z } from 'zod';

/** Year in review on demand (PLAN §3.16). */
export const AdminGenerateYearRecapRequest = z
  .object({
    /** Calendar year; default = the current year in the group's timezone. */
    year: z.number().int().min(2020).max(2100).optional(),
    /** Send the `yearRecap` push to the members (default true). */
    notify: z.boolean().optional(),
  })
  .meta({ id: 'AdminGenerateYearRecapRequest' });
export type AdminGenerateYearRecapRequest = z.infer<typeof AdminGenerateYearRecapRequest>;

/** periodStart = 1 Jan, periodEnd = 31 Dec (inclusive), group-local dates. */
export const AdminGenerateYearRecapResult = z
  .object({
    recapId: z.uuid(),
    year: z.number().int(),
    periodStart: z.string(),
    periodEnd: z.string(),
    pushedTo: z.number().int(),
  })
  .meta({ id: 'AdminGenerateYearRecapResult' });
export type AdminGenerateYearRecapResult = z.infer<typeof AdminGenerateYearRecapResult>;
