import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { StorageService } from '../storage/storage.service.js';
import { unauthorized } from '../common/errors.js';
import { normalizeLocale } from '../common/i18n.js';
import type { AuthUser } from '../auth/decorators.js';
import { AccountDeletionService } from './account-deletion.service.js';
import { toMe } from './me.mapper.js';
import type { Me, RegisterDeviceRequest, UpdateMeRequest } from './me.schemas.js';

@Injectable()
export class MeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly deletion: AccountDeletionService,
  ) {}

  /** "Delete account" in Settings (PLAN §14.1, Google Play): immediate, irreversible soft delete + anonymisation. */
  async deleteAccount(userId: string): Promise<void> {
    const res = await this.prisma.$transaction((tx) => this.deletion.deleteTx(tx, userId));
    for (const run of res.effects) await run();
    await this.storage.deleteByUrl(res.avatarUrl);
  }

  async get(userId: string): Promise<Me> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt) throw unauthorized('UNAUTHORIZED', 'Account not found');
    return toMe(user);
  }

  async update(userId: string, input: UpdateMeRequest): Promise<Me> {
    const data = { ...input, ...(input.locale !== undefined ? { locale: normalizeLocale(input.locale) } : {}) };
    const user = await this.prisma.user.update({ where: { id: userId }, data });
    return toMe(user);
  }

  async setAvatar(userId: string, file: Buffer): Promise<Me> {
    const url = await this.storage.uploadAvatar(userId, file);
    const before = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { avatarUrl: true } });
    const user = await this.prisma.user.update({ where: { id: userId }, data: { avatarUrl: url } });
    await this.storage.deleteByUrl(before.avatarUrl);
    return toMe(user);
  }

  async removeAvatar(userId: string): Promise<Me> {
    const before = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { avatarUrl: true } });
    const user = await this.prisma.user.update({ where: { id: userId }, data: { avatarUrl: null } });
    await this.storage.deleteByUrl(before.avatarUrl);
    return toMe(user);
  }

  /** Stores the push token of the device the access token was issued for. */
  async registerDevice(auth: AuthUser, input: RegisterDeviceRequest): Promise<void> {
    if (!auth.deviceId) return;
    // A push token belongs to one device; if the phone switched accounts, drop it from the old device row.
    if (input.pushToken) {
      await this.prisma.device.updateMany({
        where: { pushToken: input.pushToken, id: { not: auth.deviceId } },
        data: { pushToken: null },
      });
    }
    await this.prisma.device.updateMany({
      where: { id: auth.deviceId, userId: auth.userId },
      data: {
        pushToken: input.pushToken,
        appVersion: input.appVersion,
        locale: input.locale !== undefined ? normalizeLocale(input.locale) : undefined,
        lastSeenAt: new Date(),
      },
    });
  }
}
