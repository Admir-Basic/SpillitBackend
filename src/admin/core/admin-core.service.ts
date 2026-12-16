import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import type { AdminUser } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { REDIS } from '../../redis/redis.constants.js';
import { RateLimitService } from '../../redis/rate-limit.service.js';
import { badRequest, conflict, forbidden, notFound, unauthorized } from '../../common/errors.js';
import { AdminTokens, type AuthAdmin } from './admin-auth.js';
import { AuditService } from './audit.service.js';
import { hashPassword, verifyPassword } from './password.js';
import { newTotpSecret, totpUri, verifyTotp } from './totp.js';
import type {
  AdminLoginRequest,
  AdminProfile,
  AdminRevokedSessions,
  AdminSession,
  AuditLogPage,
  AuditLogQuery,
  ChangePasswordRequest,
  CreateAdminRequest,
  TotpSetup,
  UpdateAdminRequest,
} from './admin-core.schemas.js';

const TOTP_PENDING_TTL = 10 * 60;
const pendingKey = (adminId: string) => `admin-totp-pending:${adminId}`;

export function toAdminProfile(a: AdminUser): AdminProfile {
  return {
    id: a.id,
    email: a.email,
    role: a.role,
    totpEnabled: !!a.totpSecret,
    lastLoginAt: a.lastLoginAt?.toISOString() ?? null,
    disabled: !!a.disabledAt,
    createdAt: a.createdAt.toISOString(),
  };
}

@Injectable()
export class AdminCoreService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: AdminTokens,
    private readonly audit: AuditService,
    private readonly rateLimit: RateLimitService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async login(input: AdminLoginRequest): Promise<AdminSession> {
    await this.rateLimit.hit(`admin-login:${input.email}`, 10, 15 * 60);
    const admin = await this.prisma.adminUser.findUnique({ where: { email: input.email } });
    // Same error for unknown email / wrong password / disabled account.
    if (!admin || admin.disabledAt || !(await verifyPassword(input.password, admin.passwordHash))) {
      throw unauthorized('INVALID_CREDENTIALS', 'Wrong email or password');
    }
    if (admin.totpSecret) {
      if (!input.totp) throw unauthorized('TOTP_REQUIRED', 'Enter the code from your authenticator app');
      if (!verifyTotp(admin.totpSecret, input.totp)) throw unauthorized('TOTP_INVALID', 'Wrong 2FA code');
    }
    const updated = await this.prisma.adminUser.update({ where: { id: admin.id }, data: { lastLoginAt: new Date() } });
    const session = await this.tokens.issue({ adminId: admin.id, email: admin.email, role: admin.role });
    await this.audit.log(admin.id, 'login', 'admin', admin.id);
    return { ...session, admin: toAdminProfile(updated) };
  }

  /** Renews the access token; the refresh token is rotated (single use). */
  async refresh(refreshToken: string): Promise<AdminSession> {
    const { adminId, ...session } = await this.tokens.rotate(refreshToken);
    const admin = await this.prisma.adminUser.findUniqueOrThrow({ where: { id: adminId } });
    return { ...session, admin: toAdminProfile(admin) };
  }

  /** Ends the session of this refresh token (the access tokens of that session stop working at once). */
  async logout(refreshToken: string): Promise<void> {
    const adminId = await this.tokens.revoke(refreshToken);
    if (adminId) await this.audit.log(adminId, 'logout', 'admin', adminId);
  }

  /** Signs the admin out everywhere except the current session. */
  async logoutOthers(admin: AuthAdmin): Promise<AdminRevokedSessions> {
    const revoked = await this.tokens.revokeAll(admin.adminId, admin.sessionId);
    await this.audit.log(admin.adminId, 'logout.others', 'admin', admin.adminId, { revoked });
    return { revoked };
  }

  async me(adminId: string): Promise<AdminProfile> {
    return toAdminProfile(await this.prisma.adminUser.findUniqueOrThrow({ where: { id: adminId } }));
  }

  async totpSetup(admin: AuthAdmin): Promise<TotpSetup> {
    const secret = newTotpSecret();
    await this.redis.set(pendingKey(admin.adminId), secret, 'EX', TOTP_PENDING_TTL);
    return { secret, otpauthUrl: totpUri(secret, admin.email) };
  }

  async totpEnable(admin: AuthAdmin, code: string): Promise<AdminProfile> {
    const secret = await this.redis.get(pendingKey(admin.adminId));
    if (!secret) throw badRequest('TOTP_INVALID', 'Start the 2FA setup again');
    if (!verifyTotp(secret, code)) throw badRequest('TOTP_INVALID', 'Wrong 2FA code');
    const updated = await this.prisma.adminUser.update({ where: { id: admin.adminId }, data: { totpSecret: secret } });
    await this.redis.del(pendingKey(admin.adminId));
    await this.audit.log(admin.adminId, 'totp.enable', 'admin', admin.adminId);
    return toAdminProfile(updated);
  }

  async totpDisable(admin: AuthAdmin, code: string): Promise<AdminProfile> {
    const current = await this.prisma.adminUser.findUniqueOrThrow({ where: { id: admin.adminId } });
    if (!current.totpSecret || !verifyTotp(current.totpSecret, code)) throw badRequest('TOTP_INVALID', 'Wrong 2FA code');
    const updated = await this.prisma.adminUser.update({ where: { id: admin.adminId }, data: { totpSecret: null } });
    await this.audit.log(admin.adminId, 'totp.disable', 'admin', admin.adminId);
    return toAdminProfile(updated);
  }

  async changePassword(admin: AuthAdmin, input: ChangePasswordRequest): Promise<AdminProfile> {
    const current = await this.prisma.adminUser.findUniqueOrThrow({ where: { id: admin.adminId } });
    if (!(await verifyPassword(input.current, current.passwordHash))) {
      throw unauthorized('INVALID_CREDENTIALS', 'Current password is wrong');
    }
    const updated = await this.prisma.adminUser.update({
      where: { id: admin.adminId },
      data: { passwordHash: await hashPassword(input.next) },
    });
    await this.tokens.revokeAll(admin.adminId, admin.sessionId);
    await this.audit.log(admin.adminId, 'password.change', 'admin', admin.adminId);
    return toAdminProfile(updated);
  }

  // ───── Admin accounts (OWNER) ─────

  async list(): Promise<{ items: AdminProfile[] }> {
    const rows = await this.prisma.adminUser.findMany({ orderBy: { createdAt: 'asc' } });
    return { items: rows.map(toAdminProfile) };
  }

  async create(by: AuthAdmin, input: CreateAdminRequest): Promise<AdminProfile> {
    const exists = await this.prisma.adminUser.findUnique({ where: { email: input.email } });
    if (exists) throw conflict('ALREADY_EXISTS', 'An admin with this email exists');
    const created = await this.prisma.adminUser.create({
      data: { email: input.email, role: input.role, passwordHash: await hashPassword(input.password) },
    });
    await this.audit.log(by.adminId, 'admin.create', 'admin', created.id, { email: input.email, role: input.role });
    return toAdminProfile(created);
  }

  async update(by: AuthAdmin, id: string, input: UpdateAdminRequest): Promise<AdminProfile> {
    const target = await this.prisma.adminUser.findUnique({ where: { id } });
    if (!target) throw notFound('Admin not found');
    if (id === by.adminId && (input.disabled || (input.role && input.role !== 'OWNER'))) {
      throw forbidden('FORBIDDEN_ROLE', 'You cannot demote or disable yourself');
    }
    const updated = await this.prisma.adminUser.update({
      where: { id },
      data: {
        ...(input.role ? { role: input.role } : {}),
        ...(input.disabled !== undefined ? { disabledAt: input.disabled ? new Date() : null } : {}),
        ...(input.resetTotp ? { totpSecret: null } : {}),
      },
    });
    // Disabling, a role change or a 2FA reset signs the target out everywhere.
    if (input.disabled || (input.role && input.role !== target.role) || input.resetTotp) {
      await this.tokens.revokeAll(id, id === by.adminId ? by.sessionId : undefined);
    }
    await this.audit.log(by.adminId, 'admin.update', 'admin', id, { ...input });
    return toAdminProfile(updated);
  }

  async auditLogs(q: AuditLogQuery): Promise<AuditLogPage> {
    const rows = await this.prisma.auditLog.findMany({
      where: {
        ...(q.entity ? { entity: q.entity } : {}),
        ...(q.entityId ? { entityId: q.entityId } : {}),
        ...(q.adminId ? { adminId: q.adminId } : {}),
        ...(q.before ? { id: { lt: q.before } } : {}),
      },
      orderBy: { id: 'desc' },
      take: q.limit + 1,
      include: { admin: { select: { id: true, email: true } } },
    });
    const page = rows.slice(0, q.limit);
    return {
      items: page.map((r) => ({
        id: r.id,
        admin: r.admin,
        action: r.action,
        entity: r.entity,
        entityId: r.entityId,
        diff: r.diff ?? null,
        createdAt: r.createdAt.toISOString(),
      })),
      nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }
}
