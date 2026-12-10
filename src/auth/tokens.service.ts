import { Injectable } from '@nestjs/common';
import { jwtVerify, SignJWT, decodeJwt } from 'jose';
import { env } from '../config/env.js';
import { newRefreshToken, sha256 } from '../common/ids.js';
import { unauthorized } from '../common/errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from './decorators.js';

export interface IssuedTokens {
  accessToken: string;
  accessTokenExpiresAt: string;
  refreshToken: string;
  refreshTokenExpiresAt: string;
}

const ISSUER = 'spillit';
const AUDIENCE = 'spillit-app';

/** Access token: short-lived HS256 JWT. Refresh token: opaque, stored hashed, rotated on every use. */
@Injectable()
export class TokensService {
  private readonly secret = new TextEncoder().encode(env().JWT_ACCESS_SECRET);

  constructor(private readonly prisma: PrismaService) {}

  async issue(userId: string, deviceId: string | null): Promise<IssuedTokens> {
    const accessToken = await new SignJWT(deviceId ? { did: deviceId } : {})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(env().JWT_ACCESS_TTL)
      .sign(this.secret);
    const exp = decodeJwt(accessToken).exp!;

    const refreshToken = newRefreshToken();
    const refreshExpires = new Date(Date.now() + env().JWT_REFRESH_TTL_DAYS * 86_400_000);
    await this.prisma.refreshToken.create({
      data: { userId, deviceId, tokenHash: sha256(refreshToken), expiresAt: refreshExpires },
    });

    return {
      accessToken,
      accessTokenExpiresAt: new Date(exp * 1000).toISOString(),
      refreshToken,
      refreshTokenExpiresAt: refreshExpires.toISOString(),
    };
  }

  async verifyAccess(token: string): Promise<AuthUser> {
    try {
      const { payload } = await jwtVerify(token, this.secret, { issuer: ISSUER, audience: AUDIENCE });
      if (!payload.sub) throw new Error('no sub');
      return { userId: payload.sub, deviceId: typeof payload.did === 'string' ? payload.did : null };
    } catch {
      throw unauthorized('UNAUTHORIZED', 'Invalid or expired access token');
    }
  }

  /**
   * Rotates a refresh token. Re-use of an already rotated token means it leaked:
   * every refresh token of that user is revoked.
   */
  async rotate(refreshToken: string): Promise<IssuedTokens & { userId: string }> {
    const row = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: sha256(refreshToken) },
      include: { user: { select: { bannedAt: true, deletedAt: true } } },
    });
    if (!row) throw unauthorized('INVALID_REFRESH_TOKEN', 'Unknown refresh token');
    if (row.revokedAt) {
      if (row.replacedBy) {
        await this.prisma.refreshToken.updateMany({
          where: { userId: row.userId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      throw unauthorized('INVALID_REFRESH_TOKEN', 'Refresh token was revoked');
    }
    if (row.expiresAt <= new Date() || row.user.bannedAt || row.user.deletedAt) {
      throw unauthorized('INVALID_REFRESH_TOKEN', 'Refresh token expired');
    }

    const issued = await this.issue(row.userId, row.deviceId);
    const next = await this.prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: sha256(issued.refreshToken) },
      select: { id: true },
    });
    // Conditional update: if two requests race with the same token, only one wins.
    const { count } = await this.prisma.refreshToken.updateMany({
      where: { id: row.id, revokedAt: null },
      data: { revokedAt: new Date(), replacedBy: next.id },
    });
    if (count === 0) {
      await this.prisma.refreshToken.update({ where: { id: next.id }, data: { revokedAt: new Date() } });
      throw unauthorized('INVALID_REFRESH_TOKEN', 'Refresh token was revoked');
    }
    return { ...issued, userId: row.userId };
  }

  async revoke(refreshToken: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash: sha256(refreshToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
