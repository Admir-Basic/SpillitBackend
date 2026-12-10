import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { newReferralCode } from '../common/ids.js';
import { forbidden } from '../common/errors.js';
import { normalizeLocale } from '../common/i18n.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { toMe } from '../me/me.mapper.js';
import type { AnonymousAuthRequest, AuthSession } from './auth.schemas.js';
import { TokensService } from './tokens.service.js';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokensService,
  ) {}

  /**
   * Anonymous sign-in (PLAN §4.1). The installId is a per-install secret: the same install gets its
   * account back (e.g. after the refresh token expired); a new install gets a new account.
   */
  async anonymous(input: AnonymousAuthRequest): Promise<AuthSession> {
    const locale = normalizeLocale(input.locale);
    const existing = await this.prisma.device.findUnique({
      where: { installId: input.installId },
      include: { user: true },
    });

    // A banned account stays banned on this device (no fresh anonymous account to dodge the ban).
    if (existing?.user.bannedAt && !existing.user.deletedAt) throw forbidden('USER_BANNED', 'This account is banned');
    let user = existing && !existing.user.deletedAt ? existing.user : null;
    if (!user) user = await this.createUser(locale, input.timezone ?? 'UTC');

    const device = await this.prisma.device.upsert({
      where: { installId: input.installId },
      create: {
        installId: input.installId,
        userId: user.id,
        platform: input.platform,
        appVersion: input.appVersion,
        locale,
      },
      update: {
        userId: user.id,
        platform: input.platform,
        appVersion: input.appVersion,
        locale,
        lastSeenAt: new Date(),
      },
    });
    user = await this.prisma.user.update({ where: { id: user.id }, data: { lastSeenAt: new Date() } });

    const issued = await this.tokens.issue(user.id, device.id);
    return { ...issued, user: toMe(user) };
  }

  async refresh(refreshToken: string): Promise<AuthSession> {
    const issued = await this.tokens.rotate(refreshToken);
    const user = await this.prisma.user.update({
      where: { id: issued.userId },
      data: { lastSeenAt: new Date() },
    });
    const { userId: _, ...tokens } = issued;
    return { ...tokens, user: toMe(user) };
  }

  logout(refreshToken: string): Promise<void> {
    return this.tokens.revoke(refreshToken);
  }

  private async createUser(locale: string, timezone: string) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prisma.user.create({
          data: { locale, timezone, referralCode: newReferralCode() },
        });
      } catch (e) {
        const collision = e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
        if (!collision || attempt >= 4) throw e;
      }
    }
  }
}
