import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma, type AgeRating, type Group, type Pack, type QuickGame } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { GroupAccessService } from '../groups/group-access.service.js';
import { PushQueue } from '../push/push.queue.js';
import { RealtimeEmitter } from '../realtime/realtime.emitter.js';
import { DispatchService } from '../questions/dispatch.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { PacksService } from '../packs/packs.service.js';
import { QUICK_PLAYABLE_TYPES, type RenderMember, type StoredOption } from '../questions/render.js';
import type { MemberLite, PackBrief } from '../questions/questions.schemas.js';
import { badRequest, conflict, forbidden, notFound } from '../common/errors.js';
import { normalizeLocale, pickText } from '../common/i18n.js';
import { localDate } from '../common/time.js';
import { env } from '../config/env.js';
import {
  HOT_SEAT_MIN_QUESTIONS,
  QUICK_JOIN_CODE_LENGTH,
  QUICK_MIN_PLAYERS,
  QUICK_QUESTION_COUNTS,
  buildKnowsBest,
  buildQuickSummary,
  normalizeJoinCode,
  pickQuickTemplate,
  quickJoinCode,
  quickRenderMembers,
  quickSlotKey,
} from './quick.logic.js';
import {
  activePlayersCount,
  emitQuickUpdated,
  endQuickGameTx,
  isActivePlayer,
  lockQuickGame,
  pendingPlayersCount,
} from './quick.state.js';
import type {
  CreateQuickGameRequest,
  QuickGameBrief,
  QuickGameState,
  QuickGuestState,
  QuickOverview,
  QuickScreenState,
  QuickSource,
  QuickSummary,
} from './quick.schemas.js';

type Tx = Prisma.TransactionClient;
const ACTIVE = ['LOBBY', 'PLAYING'] as const;
const isActiveStatus = (status: QuickGame['status']) => status === 'LOBBY' || status === 'PLAYING';

/** Everything a game view needs, in one query. */
const GAME_INCLUDE = {
  pack: true,
  group: { select: { locale: true, adminId: true, inviteCode: true, name: true, deletedAt: true } },
  host: { select: { referralCode: true } },
  players: { orderBy: { joinedAt: 'asc' } },
} satisfies Prisma.QuickGameInclude;
type GameRow = Prisma.QuickGameGetPayload<{ include: typeof GAME_INCLUDE }>;

/** Web link a guest opens (PLAN §3.12): same host as the group invite links, `/q/<joinCode>`. */
export const quickJoinUrl = (joinCode: string) => `${new URL(env().INVITE_BASE_URL).origin}/q/${joinCode}`;

/** Spectator page of the same game (PLAN §3.17): `/tv/<joinCode>` on the same host. */
export const quickScreenUrl = (joinCode: string) => `${new URL(env().INVITE_BASE_URL).origin}/tv/${joinCode}`;

/** "Viewer" of the TV screen: nobody — never a player, so results only come with a CLOSED question. */
const SPECTATOR_ID = '00000000-0000-0000-0000-000000000000';

const ageRatingsOf = (group: Pick<Group, 'allowAdult'>): AgeRating[] =>
  group.allowAdult ? ['ALL', 'AGE_16', 'AGE_18'] : ['ALL', 'AGE_16'];

/** Templates of a pack this group can play (active, playable type, age setting, member count). */
const playableWhere = (packIds: string[], group: Pick<Group, 'allowAdult' | 'memberCount'>): Prisma.QuestionTemplateWhereInput => ({
  packId: { in: packIds },
  isActive: true,
  type: { in: [...QUICK_PLAYABLE_TYPES] },
  ageRating: { in: ageRatingsOf(group) },
  minMembers: { lte: group.memberCount },
});

/**
 * Quick game (PLAN §3.7): the group admin plays a round of 5/10/15 questions from a QUICK pack (bought once per
 * group) or a fully played daily pack ("Replay"); members join, vote with the normal answer endpoint, results show
 * as soon as every player voted. One active game per group. State changes lock the QuickGame row.
 */
@Injectable()
export class QuickGameService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly access: GroupAccessService,
    private readonly push: PushQueue,
    private readonly realtime: RealtimeEmitter,
    private readonly dispatch: DispatchService,
    private readonly questions: QuestionsService,
    private readonly packs: PacksService,
  ) {}

  // ───────────── Overview ─────────────

  async overview(groupId: string, userId: string): Promise<QuickOverview> {
    const { group } = await this.access.requireMember(groupId, userId);
    const [active, recentGames, sources] = await Promise.all([
      this.prisma.quickGame.findFirst({ where: { groupId, status: { in: [...ACTIVE] } }, select: { id: true } }),
      this.prisma.quickGame.findMany({
        where: { groupId, status: 'FINISHED' },
        orderBy: { finishedAt: 'desc' },
        take: 5,
        include: { pack: true, _count: { select: { questions: true, players: true } } },
      }),
      this.sources(group, userId),
    ]);
    const ctx = await this.viewContext(groupId, userId, group.locale, []);
    return {
      activeGame: active ? await this.state(groupId, active.id, userId) : null,
      sources,
      recent: recentGames.map(
        (g): QuickGameBrief => ({
          id: g.id,
          status: g.status,
          pack: this.packBrief(g.pack, ctx.locales),
          host: ctx.person(g.hostId),
          questionsPlayed: g._count.questions,
          playersCount: g._count.players,
          createdAt: g.createdAt.toISOString(),
          finishedAt: g.finishedAt?.toISOString() ?? null,
        }),
      ),
      canHost: group.adminId === userId,
      questionCounts: [...QUICK_QUESTION_COUNTS],
      minPlayers: QUICK_MIN_PLAYERS,
      hotSeatMinQuestions: HOT_SEAT_MIN_QUESTIONS,
    };
  }

  /** QUICK packs (owned or not) + daily packs the group owns and has used up (none active) → "Replay". */
  private async sources(group: Group, userId: string): Promise<QuickSource[]> {
    const [packs, groupPacks] = await Promise.all([
      this.prisma.pack.findMany({ where: { isActive: true, isSystem: false }, orderBy: [{ order: 'asc' }, { createdAt: 'asc' }] }),
      this.prisma.groupPack.findMany({ where: { groupId: group.id }, select: { packId: true, remainingQuestions: true } }),
    ]);
    const owned = new Set(groupPacks.map((gp) => gp.packId));
    const activeDaily = new Set(groupPacks.filter((gp) => gp.remainingQuestions > 0).map((gp) => gp.packId));
    const quick = packs.filter((p) => p.mode === 'QUICK');
    const replay = packs.filter((p) => p.mode === 'DAILY' && owned.has(p.id) && !activeDaily.has(p.id));
    const all = [...quick, ...replay];
    if (all.length === 0) return [];

    const templates = await this.prisma.questionTemplate.findMany({
      where: playableWhere(all.map((p) => p.id), group),
      select: { packId: true, type: true, questions: { where: { groupId: group.id }, select: { id: true }, take: 1 } },
    });
    const total = new Map<string, number>();
    const unplayed = new Map<string, number>();
    const hotSeat = new Map<string, number>();
    for (const t of templates) {
      total.set(t.packId, (total.get(t.packId) ?? 0) + 1);
      if (t.type === 'PREDICT') hotSeat.set(t.packId, (hotSeat.get(t.packId) ?? 0) + 1);
      if (t.questions.length === 0) unplayed.set(t.packId, (unplayed.get(t.packId) ?? 0) + 1);
    }
    const { ctx } = await this.packs.context(group.id, userId);
    return all.map((p): QuickSource => {
      const card = this.packs.card(p, ctx);
      const totalCount = total.get(p.id) ?? 0;
      return {
        pack: card,
        kind: p.mode === 'QUICK' ? 'QUICK' : 'REPLAY',
        playable: owned.has(p.id) && card.lock === null && totalCount > 0,
        unplayedCount: unplayed.get(p.id) ?? 0,
        totalCount,
        hotSeatCount: hotSeat.get(p.id) ?? 0,
      };
    });
  }

  // ───────────── Lifecycle ─────────────

  async create(groupId: string, userId: string, input: CreateQuickGameRequest): Promise<QuickGameState> {
    const { group, member } = await this.access.requireAdmin(groupId, userId);
    const { limits, features } = await this.config.getPublicConfig();
    if (features.quickGame === false) throw badRequest('FEATURE_DISABLED', 'Quick games are off');
    const hotSeat = input.mode === 'HOT_SEAT';
    if (hotSeat && features.hotSeat === false) throw badRequest('FEATURE_DISABLED', 'Hot seat is off');
    const pack = await this.prisma.pack.findUnique({ where: { slug: input.packSlug } });
    if (!pack || !pack.isActive || pack.isSystem) throw notFound('Pack not found');

    if (group.memberCount < limits.minActiveMembers) throw conflict('GROUP_INACTIVE', 'The group needs more members first');
    if (pack.ageRating === 'AGE_18' && !group.allowAdult) throw forbidden('PACK_AGE_LOCKED', '18+ packs are off in this group');
    if (group.memberCount < pack.minMembers) throw conflict('PACK_NEEDS_MEMBERS', `Needs ${pack.minMembers} members`);
    const gps = await this.prisma.groupPack.findMany({ where: { groupId, packId: pack.id }, select: { remainingQuestions: true } });
    if (gps.length === 0) throw conflict('QUICK_NOT_PLAYABLE', 'Unlock the pack first');
    if (pack.mode === 'DAILY' && gps.some((gp) => gp.remainingQuestions > 0)) {
      throw conflict('QUICK_NOT_PLAYABLE', 'The group is still playing this pack day by day');
    }
    let targetUserId: string | null = null;
    if (hotSeat) {
      // Hot seat (PLAN §3.8): every question is about one current member (the admin included).
      const target = input.targetUserId
        ? await this.prisma.groupMember.findUnique({
            where: { groupId_userId: { groupId, userId: input.targetUserId } },
            select: { userId: true, leftAt: true },
          })
        : null;
      if (!target || target.leftAt) throw badRequest('INVALID_CHOICE', 'Pick a current member for the hot seat');
      targetUserId = target.userId;
    }
    const available = await this.prisma.questionTemplate.count({ where: this.templatesWhere([pack.id], group, hotSeat) });
    if (hotSeat && available < HOT_SEAT_MIN_QUESTIONS) {
      throw conflict('QUICK_HOT_SEAT_UNAVAILABLE', `Hot seat needs ${HOT_SEAT_MIN_QUESTIONS} questions about one member in this pack`);
    }
    if (available === 0) throw conflict('QUICK_NOT_PLAYABLE', 'No playable questions in this pack');

    const game = await this.prisma.$transaction(async (tx) => {
      // One active game per group: creations are serialised on the group row.
      await tx.$queryRaw`SELECT id FROM "Group" WHERE id = ${groupId}::uuid FOR UPDATE`;
      const running = await tx.quickGame.findFirst({ where: { groupId, status: { in: [...ACTIVE] } }, select: { id: true } });
      if (running) throw conflict('QUICK_GAME_ACTIVE', 'A quick game is already running in this group');
      return tx.quickGame.create({
        data: {
          groupId,
          packId: pack.id,
          hostId: userId,
          questionCount: Math.min(input.questionCount, available),
          mode: hotSeat ? 'HOT_SEAT' : 'CLASSIC',
          targetUserId,
          // The member in the hot seat plays from the start: their answers are the "right" ones.
          players: { create: targetUserId && targetUserId !== userId ? [{ userId }, { userId: targetUserId }] : [{ userId }] },
        },
      });
    });

    const notify = await this.prisma.groupMember.findMany({
      where: { groupId, leftAt: null, notifyDaily: true, userId: { not: userId } },
      select: { userId: true },
    });
    await this.push.enqueue({
      kind: 'quickGame',
      userIds: notify.map((m) => m.userId),
      vars: { group: group.name, name: member.nickname },
      data: { type: 'quick', groupId, gameId: game.id },
    });
    await emitQuickUpdated(this.prisma, this.realtime, game.id);
    return this.state(groupId, game.id, userId);
  }

  /** Any member, in the lobby or mid-game. Idempotent. */
  async join(groupId: string, gameId: string, userId: string): Promise<QuickGameState> {
    await this.access.requireMember(groupId, userId);
    const changed = await this.prisma.$transaction(async (tx) => {
      const game = await this.lockOwn(tx, groupId, gameId);
      if (game.status !== 'LOBBY' && game.status !== 'PLAYING') throw conflict('INVALID_STATE', 'The game is over');
      const { count } = await tx.quickGamePlayer.createMany({ data: [{ gameId, userId }], skipDuplicates: true });
      if (count > 0) await tx.quickGame.update({ where: { id: gameId }, data: { lastActivityAt: new Date() } });
      return count > 0;
    });
    if (changed) await emitQuickUpdated(this.prisma, this.realtime, gameId);
    return this.state(groupId, gameId, userId);
  }

  /** Admin: LOBBY → PLAYING with question 1 open. Needs QUICK_MIN_PLAYERS players. */
  async start(groupId: string, gameId: string, userId: string): Promise<QuickGameState> {
    await this.access.requireAdmin(groupId, userId);
    const changed = await this.prisma.$transaction(async (tx) => {
      const game = await this.lockOwn(tx, groupId, gameId);
      if (game.status === 'PLAYING') return false;
      if (game.status !== 'LOBBY') throw conflict('INVALID_STATE', 'The game is over');
      if ((await activePlayersCount(tx, gameId, groupId)) < QUICK_MIN_PLAYERS) {
        throw conflict('QUICK_NOT_ENOUGH_PLAYERS', `At least ${QUICK_MIN_PLAYERS} players are needed`);
      }
      const now = new Date();
      const opened = await this.openQuestion(tx, game, 0, now);
      if (!opened) throw conflict('QUICK_NOT_PLAYABLE', 'No playable questions in this pack');
      await tx.quickGame.update({ where: { id: gameId }, data: { status: 'PLAYING', startedAt: now } });
      return true;
    });
    if (changed) await emitQuickUpdated(this.prisma, this.realtime, gameId);
    return this.state(groupId, gameId, userId);
  }

  /** Admin: close the current question early → results for everyone. Idempotent. */
  async reveal(groupId: string, gameId: string, userId: string): Promise<QuickGameState> {
    await this.access.requireAdmin(groupId, userId);
    const changed = await this.prisma.$transaction(async (tx) => {
      const game = await this.lockOwn(tx, groupId, gameId);
      if (game.status !== 'PLAYING' || !game.currentQuestionId) throw conflict('INVALID_STATE', 'No question is being played');
      const now = new Date();
      const { count } = await tx.groupQuestion.updateMany({
        where: { id: game.currentQuestionId, status: { not: 'CLOSED' } },
        data: { status: 'CLOSED', closedAt: now },
      });
      await tx.quickGame.update({ where: { id: gameId }, data: { lastActivityAt: now } });
      return count > 0;
    });
    if (changed) await emitQuickUpdated(this.prisma, this.realtime, gameId);
    return this.state(groupId, gameId, userId);
  }

  /** Admin: after the current question closed — open the next one, or finish after the last. */
  async next(groupId: string, gameId: string, userId: string): Promise<QuickGameState> {
    await this.access.requireAdmin(groupId, userId);
    await this.prisma.$transaction(async (tx) => {
      const game = await this.lockOwn(tx, groupId, gameId);
      if (game.status !== 'PLAYING' || !game.currentQuestionId) throw conflict('INVALID_STATE', 'No question is being played');
      const current = await tx.groupQuestion.findUniqueOrThrow({ where: { id: game.currentQuestionId }, select: { status: true } });
      if (current.status !== 'CLOSED') throw conflict('QUICK_QUESTION_OPEN', 'Reveal the results first');
      const now = new Date();
      const index = game.currentIndex + 1;
      if (index >= game.questionCount || !(await this.openQuestion(tx, game, index, now))) {
        await endQuickGameTx(tx, game, now, 'FINISHED');
      }
    });
    await emitQuickUpdated(this.prisma, this.realtime, gameId);
    return this.state(groupId, gameId, userId);
  }

  /** Admin: end now — FINISHED if at least one question was played, otherwise CANCELLED. Idempotent. */
  async end(groupId: string, gameId: string, userId: string): Promise<QuickGameState> {
    await this.access.requireAdmin(groupId, userId);
    const changed = await this.prisma.$transaction(async (tx) => {
      const game = await this.lockOwn(tx, groupId, gameId);
      if (game.status !== 'LOBBY' && game.status !== 'PLAYING') return false;
      await endQuickGameTx(tx, game, new Date());
      return true;
    });
    if (changed) await emitQuickUpdated(this.prisma, this.realtime, gameId);
    return this.state(groupId, gameId, userId);
  }

  // ───────────── Guests (PLAN §3.12) ─────────────

  /**
   * Admin: open / close the web join link. Enabling gives the game a join code (kept if it already has one, so a QR
   * already on screen stays valid); disabling keeps the guests who are in but blocks new ones.
   */
  async setGuests(groupId: string, gameId: string, userId: string, enabled: boolean): Promise<QuickGameState> {
    await this.access.requireAdmin(groupId, userId);
    if (enabled) {
      const { features } = await this.config.getPublicConfig();
      if (features.quickGuests === false) throw badRequest('FEATURE_DISABLED', 'Guests are off');
    }
    let changed = false;
    for (let attempt = 0; ; attempt++) {
      try {
        changed = await this.prisma.$transaction(async (tx) => {
          const game = await this.lockOwn(tx, groupId, gameId);
          if (!isActiveStatus(game.status)) throw conflict('INVALID_STATE', 'The game is over');
          if (game.allowGuests === enabled) return false;
          if (enabled) {
            const pack = await tx.pack.findUniqueOrThrow({ where: { id: game.packId }, select: { ageRating: true } });
            if (pack.ageRating === 'AGE_18') throw conflict('QUICK_GUESTS_OFF', 'Guests cannot join 18+ packs');
          }
          await tx.quickGame.update({
            where: { id: gameId },
            data: {
              allowGuests: enabled,
              joinCode: game.joinCode ?? (enabled ? quickJoinCode(randomBytes(QUICK_JOIN_CODE_LENGTH)) : null),
              lastActivityAt: new Date(),
            },
          });
          return true;
        });
        break;
      } catch (e) {
        // Join code collision (unique): draw another one.
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' && attempt < 3) continue;
        throw e;
      }
    }
    if (changed) await emitQuickUpdated(this.prisma, this.realtime, gameId);
    return this.state(groupId, gameId, userId);
  }

  /**
   * Admin: remove a guest — they stop counting for "everyone voted" and can no longer vote (votes already cast stay).
   * If everyone else already voted, the current question closes like after a normal last vote. Idempotent.
   */
  async removeGuest(groupId: string, gameId: string, userId: string, guestUserId: string): Promise<QuickGameState> {
    await this.access.requireAdmin(groupId, userId);
    const changed = await this.prisma.$transaction(async (tx) => {
      const game = await this.lockOwn(tx, groupId, gameId);
      if (!isActiveStatus(game.status)) throw conflict('INVALID_STATE', 'The game is over');
      const player = await tx.quickGamePlayer.findUnique({ where: { gameId_userId: { gameId, userId: guestUserId } } });
      if (!player) throw notFound('Player not found');
      const isMember = (await tx.groupMember.count({ where: { groupId, userId: guestUserId, leftAt: null } })) > 0;
      if (!player.guestNickname || isMember) throw conflict('INVALID_STATE', 'Only guests can be removed');
      if (player.removedAt) return false;
      const now = new Date();
      await tx.quickGamePlayer.update({ where: { gameId_userId: { gameId, userId: guestUserId } }, data: { removedAt: now } });
      if (game.status === 'PLAYING' && game.currentQuestionId) {
        const current = await tx.groupQuestion.findUnique({
          where: { id: game.currentQuestionId },
          select: { status: true, answersCount: true },
        });
        if (
          current?.status === 'OPEN' &&
          current.answersCount > 0 &&
          (await pendingPlayersCount(tx, gameId, groupId, game.currentQuestionId)) === 0
        ) {
          await tx.groupQuestion.update({ where: { id: game.currentQuestionId }, data: { status: 'CLOSED', closedAt: now } });
        }
      }
      await tx.quickGame.update({ where: { id: gameId }, data: { lastActivityAt: now } });
      return true;
    });
    if (changed) await emitQuickUpdated(this.prisma, this.realtime, gameId);
    return this.state(groupId, gameId, userId);
  }

  /**
   * The game as one of its players sees it through the guest routes — nothing about the group except, once the game
   * is FINISHED, its invite link. 404 unless `userId` has a player row; a removed guest only learns that they were
   * removed.
   */
  async guestState(gameId: string, userId: string): Promise<QuickGuestState> {
    const game = await this.prisma.quickGame.findUnique({ where: { id: gameId }, include: GAME_INCLUDE });
    const me = game?.players.find((p) => p.userId === userId);
    if (!game || !me) throw notFound('Quick game not found');
    const ctx = await this.viewContext(game.groupId, userId, game.group.locale, game.players);
    const removed = !!me.removedAt;
    // A member who left the group (and is not a guest) has no business here any more.
    if (!removed && !isActivePlayer(me, ctx.active.has(userId))) throw notFound('Quick game not found');
    const s = removed ? null : await this.stateOf(game, userId, ctx);
    return {
      id: game.id,
      status: game.status,
      kind: game.pack.mode === 'QUICK' ? 'QUICK' : 'REPLAY',
      mode: game.mode,
      pack: this.packBrief(game.pack, ctx.locales),
      host: ctx.person(game.hostId),
      players: s?.players ?? [],
      guestIds: s?.guestIds ?? [],
      target: s?.target ?? null,
      canControl: false,
      questionCount: game.questionCount,
      currentIndex: game.currentIndex,
      current: s?.current ?? null,
      answeredCount: s?.answeredCount ?? 0,
      playersCount: s?.playersCount ?? 0,
      startedAt: game.startedAt?.toISOString() ?? null,
      finishedAt: game.finishedAt?.toISOString() ?? null,
      summary: s?.summary ?? null,
      me: { userId, nickname: ctx.person(userId, me.guestNickname ?? '?').nickname },
      removed,
      // Built like the group's own invite link; the host gets the referral credit if the guest installs and joins.
      inviteUrl:
        !removed && game.status === 'FINISHED'
          ? `${env().INVITE_BASE_URL}/${game.group.inviteCode}?r=${game.host.referralCode}`
          : null,
    };
  }

  // ───────────── TV screen (PLAN §3.17) ─────────────

  /**
   * The game for the public spectator page, found by its join code. Exists only while the host keeps the guest link
   * on (`allowGuests`; it stays readable after the game ends, for the summary) and `features.tvScreen` — otherwise
   * the same 404 as an unknown code. Built from the players' own view with a viewer who never voted, so the result
   * rules stay in one place: nothing before the question is CLOSED, no voters on anonymous questions.
   */
  async screenState(code: string): Promise<QuickScreenState> {
    const game = await this.prisma.quickGame.findUnique({ where: { joinCode: normalizeJoinCode(code) }, include: GAME_INCLUDE });
    if (!game || !game.joinCode || !game.allowGuests || game.group.deletedAt) throw notFound('Quick game not found');
    const { features } = await this.config.getPublicConfig();
    if (features.tvScreen === false) throw notFound('Quick game not found');

    const ctx = await this.viewContext(game.groupId, SPECTATOR_ID, game.group.locale, game.players);
    const s = await this.stateOf(game, SPECTATOR_ID, ctx);
    const q = s.current;
    const closed = q?.status === 'CLOSED';
    const answered = new Set(
      q ? (await this.prisma.answer.findMany({ where: { groupQuestionId: q.id }, select: { userId: true } })).map((a) => a.userId) : [],
    );
    const guestIds = new Set(s.guestIds ?? []);
    return {
      code: game.joinCode,
      joinUrl: isActiveStatus(game.status) ? quickJoinUrl(game.joinCode) : null,
      status: game.status,
      mode: game.mode,
      target: s.target ?? null,
      groupName: game.group.name,
      pack: s.pack,
      questionCount: game.questionCount,
      currentIndex: game.currentIndex,
      players: s.players.map((p) => ({ ...p, isGuest: guestIds.has(p.userId), answered: answered.has(p.userId) })),
      playersCount: s.playersCount,
      current: q
        ? {
            id: q.id,
            status: closed ? 'CLOSED' : 'OPEN',
            type: q.type,
            text: q.text ?? '',
            isAnonymous: q.isAnonymous,
            multiSelect: q.multiSelect,
            options: q.options,
            assignees: q.assignees,
            answeredCount: q.answersCount,
            expectedCount: q.eligibleCount,
            results: closed ? q.results : null,
            hotSeatAnswer: closed ? (q.hotSeat?.answer ?? null) : null,
          }
        : null,
      summary: s.summary,
    };
  }

  // ───────────── State ─────────────

  async get(groupId: string, gameId: string, userId: string): Promise<QuickGameState> {
    await this.access.requireMember(groupId, userId);
    return this.state(groupId, gameId, userId);
  }

  private async state(groupId: string, gameId: string, userId: string): Promise<QuickGameState> {
    const game = await this.prisma.quickGame.findFirst({ where: { id: gameId, groupId }, include: GAME_INCLUDE });
    if (!game) throw notFound('Quick game not found');
    return this.stateOf(game, userId, await this.viewContext(groupId, userId, game.group.locale, game.players));
  }

  /** The caller has verified that `userId` may see this game (group member, or a player on the guest routes). */
  private async stateOf(game: GameRow, userId: string, ctx: ViewCtx): Promise<QuickGameState> {
    const groupId = game.groupId;
    // Members still in the group + guests the host hasn't removed.
    const active = game.players.filter((p) => isActivePlayer(p, ctx.active.has(p.userId)));
    const players = active.map((p) => ctx.person(p.userId));
    const guestsEnabled = game.allowGuests && isActiveStatus(game.status);
    const { features } = await this.config.getPublicConfig();

    const current =
      game.status === 'PLAYING' && game.currentQuestionId
        ? await this.questions.getQuickQuestion(game.id, game.currentQuestionId, userId, game.group.locale)
        : null;

    return {
      id: game.id,
      groupId,
      status: game.status,
      kind: game.pack.mode === 'QUICK' ? 'QUICK' : 'REPLAY',
      pack: this.packBrief(game.pack, ctx.locales),
      host: ctx.person(game.hostId),
      players,
      meJoined: game.players.some((p) => p.userId === userId),
      canControl: game.group.adminId === userId,
      questionCount: game.questionCount,
      currentIndex: game.currentIndex,
      current,
      answeredCount: current?.answersCount ?? 0,
      playersCount: players.length,
      createdAt: game.createdAt.toISOString(),
      startedAt: game.startedAt?.toISOString() ?? null,
      finishedAt: game.finishedAt?.toISOString() ?? null,
      summary:
        game.status === 'FINISHED'
          ? await this.summary(
              game,
              game.players.filter((p) => !p.removedAt).map((p) => p.userId),
              ctx,
            )
          : null,
      mode: game.mode,
      target: game.mode === 'HOT_SEAT' && game.targetUserId ? ctx.person(game.targetUserId) : null,
      guestsEnabled,
      joinUrl: guestsEnabled && game.joinCode ? quickJoinUrl(game.joinCode) : null,
      guestIds: active.filter((p) => p.guestNickname !== null && !ctx.active.has(p.userId)).map((p) => p.userId),
      screenUrl: guestsEnabled && game.joinCode && features.tvScreen !== false ? quickScreenUrl(game.joinCode) : null,
    };
  }

  private async summary(
    game: Pick<QuickGame, 'id' | 'mode' | 'targetUserId'>,
    playerIds: string[],
    ctx: ViewCtx,
  ): Promise<QuickSummary> {
    const rows = await this.prisma.groupQuestion.findMany({
      where: { quickGameId: game.id },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        type: true,
        isAnonymous: true,
        options: true,
        renderedText: true,
        answers: { select: { userId: true, choice: true } },
      },
    });
    const questions = rows.map((q) => ({
      id: q.id,
      text: pickText(q.renderedText, ...ctx.locales),
      type: q.type,
      isAnonymous: q.isAnonymous,
      options: q.options as unknown as StoredOption[],
      answers: q.answers.map((a) => ({ userId: a.userId, choice: Array.isArray(a.choice) ? (a.choice as string[]) : [] })),
    }));
    const data = buildQuickSummary(
      questions,
      playerIds,
      (o) =>
        o.kind === 'member'
          ? ctx.person(o.userId, o.nickname).nickname
          : o.kind === 'team'
            ? o.members.map((m) => ctx.person(m.userId, m.nickname).nickname).join(' & ')
            : pickText(o.label, ...ctx.locales),
    );
    return {
      questions: data.questions.map((q, index) => ({
        questionId: q.questionId,
        index,
        text: q.text,
        type: q.type,
        isAnonymous: q.isAnonymous,
        totalVotes: q.totalVotes,
        winners: q.winnerUserIds.map((id) => ctx.person(id)),
        winnerLabels: q.winnerLabels,
      })),
      mostPicked: data.mostPicked ? { member: ctx.person(data.mostPicked.userId), count: data.mostPicked.count } : null,
      mostInSync: data.mostInSync ? { member: ctx.person(data.mostInSync.userId), matches: data.mostInSync.matches } : null,
      answersByPlayer: data.answersByPlayer.map((a) => ({ member: ctx.person(a.userId), answers: a.answers })),
      // Hot seat (PLAN §3.8): "who knows you best". Hot seat questions are never anonymous.
      ...(game.mode === 'HOT_SEAT' && game.targetUserId
        ? {
            knowsBest: buildKnowsBest(questions, game.targetUserId, playerIds).map((k) => ({
              member: ctx.person(k.userId),
              matches: k.matches,
              total: k.total,
            })),
          }
        : {}),
    };
  }

  // ───────────── Internals ─────────────

  private async lockOwn(tx: Tx, groupId: string, gameId: string): Promise<QuickGame> {
    const game = await lockQuickGame(tx, gameId);
    if (!game || game.groupId !== groupId) throw notFound('Quick game not found');
    return game;
  }

  /**
   * Draws and opens question `index` (0-based): a template not used in this game — unplayed by the group first, then
   * the least recently played — rendered with the players, guests included (or everyone when the template needs more
   * people). Hot seat: PREDICT templates only, `{X}` = the target, never anonymous.
   * Returns the question id, or null when the pack has nothing left to play.
   */
  private async openQuestion(tx: Tx, game: QuickGame, index: number, now: Date): Promise<string | null> {
    const group = await tx.group.findUniqueOrThrow({
      where: { id: game.groupId },
      include: { members: { where: { leftAt: null }, select: { userId: true, nickname: true }, orderBy: { joinedAt: 'asc' } } },
    });
    const members: RenderMember[] = group.members.map((m) => ({ userId: m.userId, nickname: m.nickname }));
    const hotSeat = game.mode === 'HOT_SEAT' && !!game.targetUserId;
    const templates = await tx.questionTemplate.findMany({
      where: this.templatesWhere([game.packId], { allowAdult: group.allowAdult, memberCount: members.length }, hotSeat),
    });
    if (templates.length === 0) return null;
    // Sequential on purpose: one transaction = one connection.
    const used = await tx.groupQuestion.findMany({ where: { quickGameId: game.id }, select: { templateId: true } });
    const last = await tx.groupQuestion.groupBy({
      by: ['templateId'],
      where: { groupId: game.groupId, templateId: { in: templates.map((t) => t.id) } },
      _max: { createdAt: true },
    });
    const lastPlayed = new Map<string, Date>();
    for (const row of last) if (row.templateId && row._max.createdAt) lastPlayed.set(row.templateId, row._max.createdAt);
    const template = pickQuickTemplate(templates, lastPlayed, new Set(used.map((u) => u.templateId).filter((id): id is string => !!id)));
    if (!template) return null;

    const rows = await tx.quickGamePlayer.findMany({
      where: { gameId: game.id, removedAt: null },
      orderBy: { joinedAt: 'asc' },
      select: { userId: true, guestNickname: true },
    });
    const playerIds = new Set(rows.map((p) => p.userId));
    const memberIds = new Set(members.map((m) => m.userId));
    // Guests (PLAN §3.12) can be picked in "who of us" questions under their guest nickname.
    const guests: RenderMember[] = rows.flatMap((p) =>
      p.guestNickname !== null && !memberIds.has(p.userId) ? [{ userId: p.userId, nickname: p.guestNickname }] : [],
    );
    const players = [...members.filter((m) => playerIds.has(m.userId)), ...guests];
    let target: RenderMember | undefined;
    if (hotSeat && game.targetUserId) {
      target =
        members.find((m) => m.userId === game.targetUserId) ??
        // The target left the group mid-game: the round stays about them.
        (await tx.groupMember.findUnique({
          where: { groupId_userId: { groupId: game.groupId, userId: game.targetUserId } },
          select: { userId: true, nickname: true },
        })) ??
        undefined;
    }
    const questionId = await this.dispatch.createQuickQuestion(tx, {
      groupId: game.groupId,
      forDate: localDate(group.timezone, now),
      slotKey: quickSlotKey(game.id, index + 1),
      template,
      members: quickRenderMembers(template.minMembers, players, [...members, ...guests]),
      quickGameId: game.id,
      hostId: game.hostId,
      now,
      hotSeat: target,
    });
    await tx.quickGame.update({
      where: { id: game.id },
      data: { currentIndex: index, currentQuestionId: questionId, lastActivityAt: now },
    });
    await tx.group.update({ where: { id: game.groupId }, data: { lastActivityAt: now } });
    return questionId;
  }

  /** Playable templates of the packs; hot seat rounds (PLAN §3.8) only draw PREDICT ones. */
  private templatesWhere(
    packIds: string[],
    group: Pick<Group, 'allowAdult' | 'memberCount'>,
    hotSeat: boolean,
  ): Prisma.QuestionTemplateWhereInput {
    const where = playableWhere(packIds, group);
    return hotSeat ? { ...where, type: 'PREDICT' } : where;
  }

  /** `guests`: the game's player rows — guests (not group members) are shown under their guest nickname. */
  private async viewContext(
    groupId: string,
    userId: string,
    groupLocale: string,
    guests: { userId: string; guestNickname: string | null }[],
  ): Promise<ViewCtx> {
    const [user, members] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: userId }, select: { locale: true } }),
      this.prisma.groupMember.findMany({
        where: { groupId },
        select: { userId: true, nickname: true, leftAt: true, user: { select: { avatarUrl: true } } },
      }),
    ]);
    const people = new Map<string, MemberLite>(
      members.map((m) => [m.userId, { userId: m.userId, nickname: m.nickname, avatarUrl: m.user.avatarUrl }]),
    );
    for (const g of guests) {
      if (g.guestNickname !== null && !people.has(g.userId)) {
        people.set(g.userId, { userId: g.userId, nickname: g.guestNickname, avatarUrl: null });
      }
    }
    return {
      // No such user (the TV screen's spectator): the group's language.
      locales: user ? [normalizeLocale(user.locale), groupLocale] : [groupLocale],
      active: new Set(members.filter((m) => !m.leftAt).map((m) => m.userId)),
      person: (id, fallback = '?') => people.get(id) ?? { userId: id, nickname: fallback, avatarUrl: null },
    };
  }

  private packBrief(pack: Pack, locales: string[]): PackBrief {
    return {
      slug: pack.slug,
      name: pickText(pack.name, ...locales),
      emoji: pack.emoji,
      iconUrl: pack.iconUrl,
      color: Array.isArray(pack.color) ? (pack.color as string[]) : null,
    };
  }
}

interface ViewCtx {
  locales: string[];
  /** Current members. */
  active: Set<string>;
  person: (userId: string, fallbackNickname?: string) => MemberLite;
}
