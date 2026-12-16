import {
  applyDecorators,
  createParamDecorator,
  Injectable,
  SetMetadata,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import { jwtVerify, SignJWT, decodeJwt } from 'jose';
import type { AdminRole } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { env } from '../../config/env.js';
import { newRefreshToken, sha256 } from '../../common/ids.js';
import { forbidden, unauthorized } from '../../common/errors.js';
import { Public } from '../../auth/decorators.js';

/**
 * Admin dashboard auth (PLAN §10): separate JWT (ADMIN_JWT_SECRET, audience `spillit-admin`) — an app token can never
 * reach /v1/admin/*. Roles: OWNER (all), ADMIN (all but admin accounts), CONTENT (packs/questions/config of content),
 * SUPPORT (support + users, no finances).
 */
export interface AuthAdmin {
  adminId: string;
  email: string;
  role: AdminRole;
  /** Login session (refresh-token family) the access token belongs to. */
  sessionId: string;
}

const ISSUER = 'spillit';
const AUDIENCE = 'spillit-admin';
const ROLES_KEY = 'spillit:adminRoles';

export interface AdminIssuedTokens {
  accessToken: string;
  expiresAt: string;
  refreshToken: string;
  refreshTokenExpiresAt: string;
}

/**
 * A rotated refresh token presented again within this window is treated as a concurrent refresh (two tabs / parallel
 * requests), not as theft: that request fails, but the session stays. Later re-use revokes the whole session.
 */
const REUSE_GRACE_MS = 30_000;

/**
 * Access token: short-lived HS256 JWT carrying the session id (`sid` = refresh-token family). Refresh token: opaque,
 * stored hashed, rotated on every use. Revoking a family logs that session out at once — the guard checks it.
 */
@Injectable()
export class AdminTokens {
  private readonly secret = new TextEncoder().encode(env().ADMIN_JWT_SECRET);

  constructor(private readonly prisma: PrismaService) {}

  /** New login session. */
  async issue(admin: Pick<AuthAdmin, 'adminId' | 'email' | 'role'>): Promise<AdminIssuedTokens> {
    return this.issueInFamily(admin, randomUUID());
  }

  private async issueInFamily(
    admin: Pick<AuthAdmin, 'adminId' | 'email' | 'role'>,
    familyId: string,
  ): Promise<AdminIssuedTokens & { tokenId: string }> {
    const accessToken = await new SignJWT({ email: admin.email, role: admin.role, sid: familyId })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(admin.adminId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(env().ADMIN_JWT_TTL)
      .sign(this.secret);
    const refreshToken = newRefreshToken();
    const refreshExpires = new Date(Date.now() + env().ADMIN_REFRESH_TTL_DAYS * 86_400_000);
    const row = await this.prisma.adminRefreshToken.create({
      data: { adminId: admin.adminId, familyId, tokenHash: sha256(refreshToken), expiresAt: refreshExpires },
      select: { id: true },
    });
    return {
      accessToken,
      expiresAt: new Date(decodeJwt(accessToken).exp! * 1000).toISOString(),
      refreshToken,
      refreshTokenExpiresAt: refreshExpires.toISOString(),
      tokenId: row.id,
    };
  }

  async verify(token: string): Promise<{ adminId: string; sessionId: string }> {
    try {
      const { payload } = await jwtVerify(token, this.secret, { issuer: ISSUER, audience: AUDIENCE });
      if (!payload.sub || typeof payload.sid !== 'string') throw new Error('no sub/sid');
      return { adminId: payload.sub, sessionId: payload.sid };
    } catch {
      throw unauthorized('UNAUTHORIZED', 'Invalid or expired admin token');
    }
  }

  /** True while the login session has a live (not revoked, not expired) refresh token. */
  async isSessionActive(adminId: string, sessionId: string): Promise<boolean> {
    const row = await this.prisma.adminRefreshToken.findFirst({
      where: { familyId: sessionId, adminId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true },
    });
    return !!row;
  }

  /** Rotates a refresh token; re-use of an already rotated one (after the grace window) ends that session. */
  async rotate(refreshToken: string): Promise<AdminIssuedTokens & { adminId: string }> {
    const row = await this.prisma.adminRefreshToken.findUnique({
      where: { tokenHash: sha256(refreshToken) },
      include: { admin: true },
    });
    if (!row) throw unauthorized('INVALID_REFRESH_TOKEN', 'Unknown refresh token');
    if (row.revokedAt) {
      if (row.replacedBy && Date.now() - row.revokedAt.getTime() > REUSE_GRACE_MS) {
        await this.revokeFamily(row.familyId);
      }
      throw unauthorized('INVALID_REFRESH_TOKEN', 'Refresh token was revoked');
    }
    if (row.expiresAt <= new Date() || row.admin.disabledAt) {
      throw unauthorized('INVALID_REFRESH_TOKEN', 'Refresh token expired');
    }

    const { admin } = row;
    const issued = await this.issueInFamily({ adminId: admin.id, email: admin.email, role: admin.role }, row.familyId);
    // Conditional update: if two requests race with the same token, only one wins.
    const { count } = await this.prisma.adminRefreshToken.updateMany({
      where: { id: row.id, revokedAt: null },
      data: { revokedAt: new Date(), replacedBy: issued.tokenId },
    });
    if (count === 0) {
      await this.prisma.adminRefreshToken.update({ where: { id: issued.tokenId }, data: { revokedAt: new Date() } });
      throw unauthorized('INVALID_REFRESH_TOKEN', 'Refresh token was revoked');
    }
    const { tokenId: _tokenId, ...tokens } = issued;
    return { ...tokens, adminId: admin.id };
  }

  /** Logout: ends the session the refresh token belongs to. Unknown tokens are ignored. */
  async revoke(refreshToken: string): Promise<string | null> {
    const row = await this.prisma.adminRefreshToken.findUnique({
      where: { tokenHash: sha256(refreshToken) },
      select: { familyId: true, adminId: true },
    });
    if (!row) return null;
    await this.revokeFamily(row.familyId);
    return row.adminId;
  }

  async revokeFamily(familyId: string): Promise<void> {
    await this.prisma.adminRefreshToken.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date() } });
  }

  /** Ends every session of an admin, optionally keeping one (e.g. the one that just changed the password). */
  async revokeAll(adminId: string, exceptSessionId?: string): Promise<number> {
    const { count } = await this.prisma.adminRefreshToken.updateMany({
      where: { adminId, revokedAt: null, ...(exceptSessionId ? { familyId: { not: exceptSessionId } } : {}) },
      data: { revokedAt: new Date() },
    });
    return count;
  }
}

/** Checks the admin token, that its session is still active and the account enabled, and the route's roles (role read fresh from the DB). */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: AdminTokens,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string | undefined>; admin?: AuthAdmin }>();
    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) throw unauthorized('UNAUTHORIZED', 'Missing admin token');
    const { adminId, sessionId } = await this.tokens.verify(token);
    const [admin, active] = await Promise.all([
      this.prisma.adminUser.findUnique({ where: { id: adminId } }),
      this.tokens.isSessionActive(adminId, sessionId),
    ]);
    if (!admin || admin.disabledAt) throw unauthorized('UNAUTHORIZED', 'Admin account disabled');
    if (!active) throw unauthorized('SESSION_ENDED', 'Admin session ended');
    req.admin = { adminId: admin.id, email: admin.email, role: admin.role, sessionId };

    const roles = this.reflector.getAllAndOverride<AdminRole[] | undefined>(ROLES_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (roles?.length && admin.role !== 'OWNER' && !roles.includes(admin.role)) {
      throw forbidden('FORBIDDEN_ROLE', `Needs one of: ${roles.join(', ')}`);
    }
    return true;
  }
}

/**
 * Put on an admin controller (or route): skips the app AuthGuard, requires an admin token, optionally restricts roles.
 * OWNER always passes. `@Admin()` = any admin; `@Admin('ADMIN', 'SUPPORT')` = those roles (+ OWNER).
 */
export const Admin = (...roles: AdminRole[]) =>
  applyDecorators(Public(), UseGuards(AdminGuard), SetMetadata(ROLES_KEY, roles), ApiBearerAuth('admin'));

/** Route-level role override inside an @Admin() controller. */
export const AdminRoles = (...roles: AdminRole[]) => SetMetadata(ROLES_KEY, roles);

export const AdminTag = (name: string) => ApiTags(`admin-${name}`);

export const CurrentAdmin = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthAdmin => {
  return ctx.switchToHttp().getRequest<{ admin: AuthAdmin }>().admin;
});

/** Roles that may see money (purchases, revenue). */
export const FINANCE_ROLES: AdminRole[] = ['OWNER', 'ADMIN'];
