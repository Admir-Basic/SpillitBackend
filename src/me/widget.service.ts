import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { normalizeLocale, pickText, type I18nText } from '../common/i18n.js';
import type { MyWidget } from './widget.schemas.js';

export const WIDGET_MAX_GROUPS = 10;
/** Slot key of the question of the day (same value as DAILY_SLOT in the dispatcher). */
const DAILY_SLOT = 'DAILY';

/** Data for the home-screen widget (PLAN §3.18). Three queries regardless of the number of groups. */
@Injectable()
export class WidgetService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
  ) {}

  async get(userId: string): Promise<MyWidget> {
    const generatedAt = new Date().toISOString();
    const { features } = await this.config.getPublicConfig();
    if (features.widgets === false) return { groups: [], generatedAt };

    const [user, memberships] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: userId }, select: { locale: true } }),
      this.prisma.groupMember.findMany({
        where: { userId, leftAt: null, group: { deletedAt: null } },
        orderBy: { group: { lastActivityAt: 'desc' } },
        take: WIDGET_MAX_GROUPS,
        select: { streak: true, group: { select: { id: true, name: true, locale: true } } },
      }),
    ]);
    if (memberships.length === 0) return { groups: [], generatedAt };

    // The open question of the day per group (at most one is open at a time; newest first just in case).
    const open = await this.prisma.groupQuestion.findMany({
      where: { groupId: { in: memberships.map((m) => m.group.id) }, slotKey: DAILY_SLOT, status: { not: 'CLOSED' } },
      orderBy: { forDate: 'desc' },
      select: {
        id: true,
        groupId: true,
        status: true,
        renderedText: true,
        closesAt: true,
        answers: { where: { userId }, select: { id: true } },
      },
    });
    const byGroup = new Map<string, (typeof open)[number]>();
    for (const q of open) if (!byGroup.has(q.groupId)) byGroup.set(q.groupId, q);

    const locale = normalizeLocale(user?.locale);
    return {
      generatedAt,
      groups: memberships.map(({ group, streak }) => {
        const q = byGroup.get(group.id);
        return {
          id: group.id,
          name: group.name,
          state: !q ? ('NONE' as const) : q.answers.length > 0 ? ('ANSWERED' as const) : ('NEW' as const),
          questionId: q?.id ?? null,
          // WAITING = nobody revealed it yet → the text stays hidden, like everywhere else in the API.
          questionText: q && q.status !== 'WAITING' ? pickText((q.renderedText ?? {}) as I18nText, locale, group.locale) : null,
          streak,
          closesAt: q?.closesAt?.toISOString() ?? null,
        };
      }),
    };
  }
}
