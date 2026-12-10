import { Injectable } from '@nestjs/common';
import { AppConfigService } from '../app-config/app-config.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RateLimitService } from '../redis/rate-limit.service.js';
import { notFound } from '../common/errors.js';
import { normalizeLocale, pickText } from '../common/i18n.js';
import { normalizeJoinCode } from '../quick/quick.logic.js';
import { activePlayersCount } from '../quick/quick.state.js';
import type { PublicInvitePreview, PublicQuickGamePreview, PublicSupportRequest, PublicSupportResult } from './public.schemas.js';

const DEFAULT_SUBJECTS: Record<PublicSupportRequest['category'], string> = {
  CONTACT: 'Website contact',
  BUG: 'Bug report (website)',
  FEEDBACK: 'Feedback (website)',
  PAYMENT: 'Payment question (website)',
  DELETE_ACCOUNT: 'Account deletion request (website)',
};

/** Endpoints for the public website — no auth, rate-limited per IP. */
@Injectable()
export class PublicService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly rateLimit: RateLimitService,
  ) {}

  async invitePreview(code: string, ip: string): Promise<PublicInvitePreview> {
    // Generous: the website renders /j/[code] on its server, so many visitors share one IP. Invite codes are long
    // random strings (no practical enumeration), and the response holds no personal data.
    await this.rateLimit.hit(`public:invite:${ip}`, 600, 60);
    const group = await this.prisma.group.findUnique({
      where: { inviteCode: code },
      select: { name: true, memberCount: true, deletedAt: true },
    });
    if (!group || group.deletedAt) throw notFound('Invite not found');
    const { limits } = await this.config.getPublicConfig();
    return { name: group.name, memberCount: group.memberCount, maxMembers: limits.maxMembers };
  }

  /** Guest join page (PLAN §3.12). The code is short, so this is limited tighter than invites; no personal data. */
  async quickGamePreview(code: string, ip: string): Promise<PublicQuickGamePreview> {
    await this.rateLimit.hit(`public:quick:${ip}`, 300, 60);
    const game = await this.prisma.quickGame.findUnique({
      where: { joinCode: normalizeJoinCode(code) },
      select: {
        id: true,
        groupId: true,
        hostId: true,
        status: true,
        allowGuests: true,
        pack: { select: { name: true } },
        group: { select: { locale: true, deletedAt: true } },
      },
    });
    if (!game || game.group.deletedAt) throw notFound('Quick game not found');
    const [{ features, limits }, host, playersCount, guests] = await Promise.all([
      this.config.getPublicConfig(),
      this.prisma.groupMember.findUnique({
        where: { groupId_userId: { groupId: game.groupId, userId: game.hostId } },
        select: { nickname: true },
      }),
      activePlayersCount(this.prisma, game.id, game.groupId),
      this.prisma.quickGamePlayer.count({ where: { gameId: game.id, guestNickname: { not: null }, removedAt: null } }),
    ]);
    const reason: PublicQuickGamePreview['reason'] =
      game.status !== 'LOBBY' && game.status !== 'PLAYING'
        ? 'ENDED'
        : !game.allowGuests || features.quickGuests === false
          ? 'GUESTS_OFF'
          : guests >= limits.quickMaxGuests
            ? 'FULL'
            : undefined;
    return {
      gameId: game.id,
      status: game.status,
      packName: pickText(game.pack.name, game.group.locale),
      hostNickname: host?.nickname ?? '?',
      playersCount,
      joinable: !reason,
      ...(reason ? { reason } : {}),
    };
  }

  async createTicket(input: PublicSupportRequest, ip: string, userAgent: string | undefined): Promise<PublicSupportResult> {
    if (input.website) return { ok: true };
    await this.rateLimit.hit(`public:support:${ip}`, 5, 3600);
    await this.rateLimit.hit(`public:support:email:${input.email}`, 5, 3600);
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const ticket = await tx.supportTicket.create({
        data: {
          category: input.category,
          subject: input.subject ?? DEFAULT_SUBJECTS[input.category],
          contactEmail: input.email,
          // The typed User ID is only a hint for support (refType "user"); the ticket is NOT linked to that account.
          refType: input.userId ? 'user' : 'web',
          refId: input.userId || null,
          priority: input.category === 'DELETE_ACCOUNT' ? 'HIGH' : 'NORMAL',
          deviceInfo: { source: 'web', locale: normalizeLocale(input.locale), userAgent: userAgent?.slice(0, 200) ?? null },
          lastMessageAt: now,
        },
      });
      await tx.supportMessage.create({
        data: { ticketId: ticket.id, authorType: 'USER', text: input.text, createdAt: now },
      });
    });
    return { ok: true };
  }
}
