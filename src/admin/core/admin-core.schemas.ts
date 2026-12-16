import { z } from 'zod';

export const AdminRoleSchema = z.enum(['OWNER', 'ADMIN', 'CONTENT', 'SUPPORT']).meta({ id: 'AdminRole' });

export const AdminProfile = z
  .object({
    id: z.uuid(),
    email: z.string(),
    role: AdminRoleSchema,
    totpEnabled: z.boolean(),
    lastLoginAt: z.iso.datetime().nullable(),
    disabled: z.boolean(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'AdminProfile' });
export type AdminProfile = z.infer<typeof AdminProfile>;

export const AdminLoginRequest = z
  .object({
    email: z.string().trim().toLowerCase().email(),
    password: z.string().min(1).max(200),
    /** 6-digit code from the authenticator app, once 2FA is on. */
    totp: z.string().trim().max(10).optional(),
  })
  .meta({ id: 'AdminLoginRequest' });
export type AdminLoginRequest = z.infer<typeof AdminLoginRequest>;

export const AdminSession = z
  .object({
    /** Short-lived (ADMIN_JWT_TTL, 15 min) — renew with POST /admin/auth/refresh. */
    accessToken: z.string(),
    expiresAt: z.iso.datetime(),
    /** Opaque, single use: every refresh returns a new one. */
    refreshToken: z.string(),
    refreshTokenExpiresAt: z.iso.datetime(),
    admin: AdminProfile,
  })
  .meta({ id: 'AdminSession' });
export type AdminSession = z.infer<typeof AdminSession>;

export const AdminRefreshRequest = z
  .object({ refreshToken: z.string().min(10).max(200) })
  .meta({ id: 'AdminRefreshRequest' });
export type AdminRefreshRequest = z.infer<typeof AdminRefreshRequest>;

export const AdminRevokedSessions = z.object({ revoked: z.number().int() }).meta({ id: 'AdminRevokedSessions' });
export type AdminRevokedSessions = z.infer<typeof AdminRevokedSessions>;

export const TotpSetup = z
  .object({ secret: z.string(), otpauthUrl: z.string() })
  .meta({ id: 'TotpSetup' });
export type TotpSetup = z.infer<typeof TotpSetup>;

export const TotpCodeRequest = z.object({ code: z.string().trim().min(6).max(10) }).meta({ id: 'TotpCodeRequest' });
export type TotpCodeRequest = z.infer<typeof TotpCodeRequest>;

export const ChangePasswordRequest = z
  .object({ current: z.string().min(1), next: z.string().min(10).max(200) })
  .meta({ id: 'ChangePasswordRequest' });
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequest>;

export const CreateAdminRequest = z
  .object({
    email: z.string().trim().toLowerCase().email(),
    role: AdminRoleSchema,
    /** Initial password; the admin should change it and turn on 2FA. */
    password: z.string().min(10).max(200),
  })
  .meta({ id: 'CreateAdminRequest' });
export type CreateAdminRequest = z.infer<typeof CreateAdminRequest>;

export const UpdateAdminRequest = z
  .object({ role: AdminRoleSchema.optional(), disabled: z.boolean().optional(), resetTotp: z.boolean().optional() })
  .meta({ id: 'UpdateAdminRequest' });
export type UpdateAdminRequest = z.infer<typeof UpdateAdminRequest>;

export const AdminList = z.object({ items: z.array(AdminProfile) }).meta({ id: 'AdminList' });
export type AdminList = z.infer<typeof AdminList>;

export const AuditLogQuery = z.object({
  entity: z.string().max(40).optional(),
  entityId: z.string().max(64).optional(),
  adminId: z.uuid().optional(),
  before: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type AuditLogQuery = z.infer<typeof AuditLogQuery>;

export const AuditLogItem = z
  .object({
    id: z.uuid(),
    admin: z.object({ id: z.uuid(), email: z.string() }),
    action: z.string(),
    entity: z.string(),
    entityId: z.string().nullable(),
    diff: z.unknown().nullable(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'AuditLogItem' });

export const AuditLogPage = z
  .object({ items: z.array(AuditLogItem), nextCursor: z.uuid().nullable() })
  .meta({ id: 'AuditLogPage' });
export type AuditLogPage = z.infer<typeof AuditLogPage>;
