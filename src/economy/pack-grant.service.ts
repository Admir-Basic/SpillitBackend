import { Injectable } from '@nestjs/common';
import type { PackMode, PaidWith, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { PushQueue } from '../push/push.queue.js';
import { RealtimeEmitter } from '../realtime/realtime.emitter.js';
import { DispatchService } from '../questions/dispatch.service.js';
import { conflict, forbidden, notFound } from '../common/errors.js';
import { pickText } from '../common/i18n.js';

type Tx = Prisma.TransactionClient;

export interface GrantedPack {
  groupPackId: string;
  groupId: string;
  packSlug: string;
  packName: unknown;
  boughtById: string;
  firstQuestionId: string | null;
}

/**
 * Gives a pack to a group (coins, IAP, promo, free starter) — PLAN §5.2, §3.6:
 * one GroupPack with `questionsPerPurchase` questions; its first question opens right away, then one per day.
 * Callers run `grant` inside their transaction and `announce` after it committed.
 */
@Injectable()
export class PackGrantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly dispatch: DispatchService,
    private readonly realtime: RealtimeEmitter,
    private readonly push: PushQueue,
  ) {}

  /** Throws a coded error when this group can't get the pack now. */
  async assertAvailable(
    tx: Tx,
    groupId: string,
    pack: { id: string; isActive: boolean; isSystem: boolean; ageRating: string; minMembers: number; priceCoins: number; mode: PackMode },
  ): Promise<void> {
    const { limits } = await this.config.getPublicConfig();
    if (!pack.isActive || pack.isSystem) throw notFound('Pack not available');
    const group = await tx.group.findUniqueOrThrow({ where: { id: groupId }, select: { allowAdult: true, memberCount: true } });
    if (group.memberCount < limits.minActiveMembers) throw conflict('GROUP_INACTIVE', 'The group needs more members first');
    if (pack.ageRating === 'AGE_18' && !group.allowAdult) throw forbidden('PACK_AGE_LOCKED', '18+ packs are off in this group');
    if (group.memberCount < pack.minMembers) throw conflict('PACK_NEEDS_MEMBERS', `Needs ${pack.minMembers} members`);
    if (pack.mode === 'QUICK') {
      // Quick game packs (PLAN §3.7) are bought once per group and then played as often as the group likes.
      const owned = await tx.groupPack.findFirst({ where: { groupId, packId: pack.id }, select: { id: true } });
      if (owned) throw conflict('PACK_ALREADY_OWNED', 'The group already owns this pack');
      return;
    }
    const active = await tx.groupPack.findFirst({
      where: { groupId, packId: pack.id, remainingQuestions: { gt: 0 } },
      select: { id: true },
    });
    if (active) throw conflict('PACK_ACTIVE', 'The group is still playing this pack');
    if (pack.priceCoins === 0) {
      const claimed = await tx.groupPack.findFirst({ where: { groupId, packId: pack.id }, select: { id: true } });
      if (claimed) throw conflict('PACK_ALREADY_CLAIMED', 'The free pack was already used in this group');
    }
  }

  async grant(
    tx: Tx,
    g: { groupId: string; packId: string; userId: string; paidWith: PaidWith; purchaseId?: string },
  ): Promise<GrantedPack> {
    const pack = await tx.pack.findUniqueOrThrow({ where: { id: g.packId } });
    // QUICK packs: ownership only — 0 questions, so the dispatcher never opens a daily slot for them.
    const questions = pack.mode === 'QUICK' ? 0 : pack.questionsPerPurchase;
    const gp = await tx.groupPack.create({
      data: {
        groupId: g.groupId,
        packId: pack.id,
        boughtById: g.userId,
        paidWith: g.paidWith,
        purchaseId: g.purchaseId,
        totalQuestions: questions,
        remainingQuestions: questions,
      },
    });
    const firstQuestionId = pack.mode === 'QUICK' ? null : await this.dispatch.openPackNow(tx, gp.id);
    await tx.group.update({ where: { id: g.groupId }, data: { lastActivityAt: new Date() } });
    return {
      groupPackId: gp.id,
      groupId: g.groupId,
      packSlug: pack.slug,
      packName: pack.name,
      boughtById: g.userId,
      firstQuestionId,
    };
  }

  /** Socket events + "Sara unlocked Spicy 🌶️ for the group" push to the others. */
  async announce(p: GrantedPack): Promise<void> {
    this.realtime.toGroup(p.groupId, 'pack:unlocked', {
      groupId: p.groupId,
      groupPackId: p.groupPackId,
      packSlug: p.packSlug,
      boughtById: p.boughtById,
      firstQuestionId: p.firstQuestionId,
    });
    if (p.firstQuestionId) {
      this.realtime.toGroup(p.groupId, 'question:waiting', {
        groupId: p.groupId,
        questions: [{ questionId: p.firstQuestionId, slotKey: `PACK:${p.groupPackId}:1`, kind: 'PACK', groupPackId: p.groupPackId }],
      });
    }
    const group = await this.prisma.group.findUnique({
      where: { id: p.groupId },
      select: {
        name: true,
        locale: true,
        members: { where: { leftAt: null, notifyDaily: true }, select: { userId: true, nickname: true } },
      },
    });
    if (!group) return;
    const buyer = group.members.find((m) => m.userId === p.boughtById);
    await this.push.enqueue({
      kind: 'packUnlocked',
      userIds: group.members.filter((m) => m.userId !== p.boughtById).map((m) => m.userId),
      vars: { group: group.name, name: buyer?.nickname ?? '', text: pickText(p.packName, group.locale) },
      data: { type: 'questions', groupId: p.groupId },
    });
  }
}
