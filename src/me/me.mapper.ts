import type { User } from '../generated/prisma/client.js';
import { normalizeLocale } from '../common/i18n.js';
import type { Me } from './me.schemas.js';

export function toMe(user: User): Me {
  return {
    id: user.id,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    locale: normalizeLocale(user.locale),
    timezone: user.timezone,
    isAdult: user.isAdult,
    coinBalance: user.coinBalance,
    isPremium: user.isPremium,
    referralCode: user.referralCode,
    createdAt: user.createdAt.toISOString(),
  };
}
