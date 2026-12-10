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
import { jwtVerify, SignJWT, decodeJwt } from 'jose';
import type { AdminRole } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { env } from '../../config/env.js';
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
}

const ISSUER = 'spillit';
const AUDIENCE = 'spillit-admin';
const ROLES_KEY = 'spillit:adminRoles';

@Injectable()
export class AdminTokens {
  private readonly secret = new TextEncoder().encode(env().ADMIN_JWT_SECRET);

  async issue(admin: AuthAdmin): Promise<{ accessToken: string; expiresAt: string }> {
    const accessToken = await new SignJWT({ email: admin.email, role: admin.role })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(admin.adminId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(env().ADMIN_JWT_TTL)
      .sign(this.secret);
    return { accessToken, expiresAt: new Date(decodeJwt(accessToken).exp! * 1000).toISOString() };
  }

  async verify(token: string): Promise<string> {
    try {
      const { payload } = await jwtVerify(token, this.secret, { issuer: ISSUER, audience: AUDIENCE });
      if (!payload.sub) throw new Error('no sub');
      return payload.sub;
    } catch {
      throw unauthorized('UNAUTHORIZED', 'Invalid or expired admin token');
    }
  }
}

/** Checks the admin token, that the account is still enabled, and the route's roles (role read fresh from the DB). */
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
    const adminId = await this.tokens.verify(token);
    const admin = await this.prisma.adminUser.findUnique({ where: { id: adminId } });
    if (!admin || admin.disabledAt) throw unauthorized('UNAUTHORIZED', 'Admin account disabled');
    req.admin = { adminId: admin.id, email: admin.email, role: admin.role };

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
