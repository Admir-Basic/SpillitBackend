import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma, type GroupQuestion, type Pack, type QuickGame } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { GroupAccessService } from '../groups/group-access.service.js';
import { PushQueue } from '../push/push.queue.js';
import { RealtimeEmitter } from '../realtime/realtime.emitter.js';
import { RateLimitService } from '../redis/rate-limit.service.js';
import { badRequest, conflict, forbidden, notFound } from '../common/errors.js';
import { CoinsService, type CoinResult } from '../economy/coins.service.js';
import { ReferralsService } from '../economy/referrals.service.js';
import { normalizeLocale, pickText } from '../common/i18n.js';
import { addDays, formatDate, localDate, nextDailyAt, parseDate } from '../common/time.js';
import { DAILY_SLOT, DispatchService } from './dispatch.service.js';
import { activePlayersCount, emitQuickUpdated, isActivePlayer, lockQuickGame, pendingPlayersCount } from '../quick/quick.state.js';
import { MULTI_SELECT_TYPES, TEAMS_SEPARATOR, renderQuestion, teamsParts, type StoredOption, type TemplateOption } from './render.js';
import { tally, tallyTeams } from './results.js';
import { env } from '../config/env.js';
import { buildWrittenAnswers, cleanWrittenText, maskAnswerId, parseWritten } from './written.js';
import type {
  AnswerRequest,
  CustomQuestionRequest,
  CustomQuestionResult,
  HistoryQuery,
  HistoryResponse,
  MemberLite,
  NudgeResult,
  PackBrief,
  Question,
  QuestionOption,
  QuestionSummary,
  RateRequest,
  StreakSaveResult,
  TodayResponse,
  TodaySlot,
} from './questions.schemas.js';

const HISTORY_DEFAULT_DAYS = 30;
const HISTORY_MAX_DAYS = 92;
const NUDGE_TTL_SEC = 3 * 86_400;

type QuestionWithPack = GroupQuestion & {
  groupPack: { pack: Pack } | null;
  quickGame?: ({ pack: Pack } & Partial<Pick<QuickGame, 'mode' | 'targetUserId'>>) | null;
};

interface ViewContext {
  userId: string;
  locales: string[];
  /** Every member who was ever in the group (left members keep their nickname in history). */
  people: Map<string, MemberLite>;
  activeUserIds: string[];
}

const kindOf = (q: Pick<GroupQuestion, 'source'>) =>
  q.source === 'PACK' ? 'PACK' : q.source === 'CUSTOM' || q.source === 'AI' ? 'CUSTOM' : q.source === 'QUICK' ? 'QUICK' : 'DAILY';
/** Quick game questions (PLAN §3.7) never show up in slots, history, reminders or the recap. */
const NOT_QUICK = { not: 'QUICK' } as const;
const isDailySlot = (q: Pick<GroupQuestion, 'slotKey'>) => q.slotKey === DAILY_SLOT;
const nudgeKey = (questionId: string, userId: string) => `nudge:${questionId}:${userId}`;
/** "Pogodi ishod" (PLAN §3.9): every question except quick game ones and TEAMS takes a prediction with the vote. */
const supportsPrediction = (q: Pick<GroupQuestion, 'source' | 'type'>) =>
  q.source !== 'QUICK' && q.type !== 'TEAMS' && q.type !== 'WRITE';
/** Likes of written answers per member per minute (same budget as chat reactions). */
const LIKES_PER_MINUTE = 60;

/** TEAMS answer "<userId>=<teamKey>" list → Map. */
function parseAssignment(choice: string[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const c of choice) {
    const i = c.lastIndexOf(TEAMS_SEPARATOR);
    if (i > 0) m.set(c.slice(0, i), c.slice(i + 1));
  }
  return m;
}

@Injectable()
export class QuestionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GroupAccessService,
    private readonly config: AppConfigService,
    private readonly realtime: RealtimeEmitter,
    private readonly push: PushQueue,
    private readonly rateLimit: RateLimitService,
    private readonly coins: CoinsService,
    private readonly referrals: ReferralsService,
    private readonly dispatch: DispatchService,
  ) {}

  // ───────────── Slots (GET /groups/:id/today) ─────────────

  async today(groupId: string, userId: string): Promise<TodayResponse> {
    const { group } = await this.access.requireMember(groupId, userId);
    const { limits } = await this.config.getPublicConfig();
    const ctx = await this.viewContext(groupId, userId, group.locale);
    const isActive = group.memberCount >= limits.minActiveMembers;
    const nextAt = nextDailyAt(group.timezone, group.dailyTime, new Date(), group.questionDays).toISOString();
    const dailyUsed = await this.prisma.groupQuestion.count({ where: { groupId, source: 'DAILY', slotKey: DAILY_SLOT } });
    const dailyExhausted = dailyUsed >= limits.dailyPackQuestions;

    const current = await this.prisma.groupQuestion.findMany({
      where: { groupId, status: { not: 'CLOSED' }, source: NOT_QUICK },
      include: { groupPack: { include: { pack: true } }, answers: { where: { userId }, select: { id: true } } },
      orderBy: [{ forDate: 'desc' }, { openedAt: 'asc' }],
    });

    const summary = (q: (typeof current)[number]): QuestionSummary => this.toSummary(q, q.answers.length > 0, ctx);
    const stateOf = (q: (typeof current)[number]): TodaySlot['state'] =>
      q.status === 'WAITING' ? 'READY' : q.answers.length > 0 ? 'ANSWERED' : 'OPEN';

    const slots: TodaySlot[] = [];

    // Slot 1 — question of the day.
    const daily = current.find(isDailySlot);
    if (!isActive) {
      slots.push({
        slotKey: DAILY_SLOT,
        kind: 'DAILY',
        state: 'LOCKED',
        question: null,
        pack: null,
        nextAt: null,
        membersNeeded: limits.minActiveMembers - group.memberCount,
      });
    } else {
      slots.push({
        slotKey: DAILY_SLOT,
        kind: 'DAILY',
        state: daily ? stateOf(daily) : dailyExhausted ? 'EXHAUSTED' : 'UPCOMING',
        question: daily ? summary(daily) : null,
        pack: null,
        nextAt: !daily && dailyExhausted ? null : nextAt,
        membersNeeded: null,
      });
    }

    // Premium group bonus question(s) — shown like the question of the day.
    for (const q of current.filter((c) => c.slotKey.startsWith('BONUS:'))) {
      slots.push({ slotKey: q.slotKey, kind: 'DAILY', state: stateOf(q), question: summary(q), pack: null, nextAt, membersNeeded: null });
    }

    // One slot per unlocked pack (oldest first).
    const groupPacks = await this.prisma.groupPack.findMany({
      where: { groupId, pack: { mode: 'DAILY' } },
      include: { pack: true },
      orderBy: { boughtAt: 'asc' },
    });
    for (const gp of groupPacks) {
      const pack = this.packBrief(gp.pack, ctx.locales);
      const open = current.filter((q) => q.groupPackId === gp.id);
      if (open.length > 0) {
        for (const q of open) {
          slots.push({ slotKey: q.slotKey, kind: 'PACK', state: stateOf(q), question: summary(q), pack, nextAt, membersNeeded: null });
        }
        continue;
      }
      if (gp.remainingQuestions === 0) {
        // Exhausted packs stay visible only while the group hasn't re-bought them.
        if (groupPacks.some((o) => o.packId === gp.packId && o.remainingQuestions > 0)) continue;
        slots.push({ slotKey: `PACK:${gp.id}`, kind: 'PACK', state: 'EXHAUSTED', question: null, pack, nextAt: null, membersNeeded: null });
        continue;
      }
      const needed = gp.pack.minMembers - group.memberCount;
      slots.push({
        slotKey: `PACK:${gp.id}`,
        kind: 'PACK',
        state: needed > 0 ? 'LOCKED' : 'UPCOMING',
        question: null,
        pack,
        nextAt: needed > 0 ? null : nextAt,
        membersNeeded: needed > 0 ? needed : null,
      });
    }

    // Custom questions asked by members (Faza 3) and AI-written ones (PLAN §3.15).
    for (const q of current.filter((c) => c.source === 'CUSTOM' || c.source === 'AI')) {
      slots.push({ slotKey: q.slotKey, kind: 'CUSTOM', state: stateOf(q), question: summary(q), pack: null, nextAt: null, membersNeeded: null });
    }

    return {
      groupId,
      forDate: formatDate(localDate(group.timezone)),
      isActive,
      memberCount: group.memberCount,
      minActiveMembers: limits.minActiveMembers,
      nextAt,
      questionDays: group.questionDays,
      dailyPack: { used: Math.min(dailyUsed, limits.dailyPackQuestions), total: limits.dailyPackQuestions },
      slots,
    };
  }

  // ───────────── Single question ─────────────

  async get(groupId: string, questionId: string, userId: string): Promise<Question> {
    const { group } = await this.access.requireMember(groupId, userId);
    return this.view(await this.load(groupId, questionId), userId, group.locale);
  }

  /**
   * A question of a quick game for one of its players — member or guest (PLAN §3.12). No membership check here: the
   * caller must have verified that `userId` may see this game.
   */
  async getQuickQuestion(gameId: string, questionId: string, userId: string, groupLocale: string): Promise<Question> {
    return this.view(await this.loadQuick(gameId, questionId), userId, groupLocale);
  }

  /** WAITING → OPEN. Idempotent: if someone else revealed it first, returns the open question. */
  async reveal(groupId: string, questionId: string, userId: string): Promise<Question> {
    const { group } = await this.access.requireMember(groupId, userId);
    const q = await this.load(groupId, questionId);
    if (q.status === 'WAITING') {
      const now = new Date();
      const { count } = await this.prisma.groupQuestion.updateMany({
        where: { id: q.id, status: 'WAITING' },
        data: { status: 'OPEN', revealedById: userId, revealedAt: now, openedAt: now },
      });
      await this.prisma.group.update({ where: { id: groupId }, data: { lastActivityAt: now } });
      if (count > 0) {
        this.realtime.toGroup(groupId, 'question:revealed', {
          groupId,
          questionId: q.id,
          slotKey: q.slotKey,
          revealedById: userId,
          revealedAt: now.toISOString(),
        });
      }
    }
    return this.view(await this.load(groupId, questionId), userId, group.locale);
  }

  async answer(groupId: string, questionId: string, userId: string, input: AnswerRequest): Promise<Question> {
    const { group } = await this.access.requireMember(groupId, userId);
    const q = await this.load(groupId, questionId);
    const { fresh, coinsEarned } = await this.submitAnswer(q, userId, input, { memberCount: group.memberCount, guest: false });
    return { ...(await this.view(fresh, userId, group.locale)), coinsEarned };
  }

  /**
   * Vote of a quick game guest (PLAN §3.12). A guest is not a group member, so there is no membership check: the
   * player row (guest, not removed) is verified under the game lock. Same transaction as a member's vote (auto-close,
   * socket events for the members' apps) but no coins, no streak and no referral qualification.
   */
  async answerAsQuickGuest(gameId: string, questionId: string, userId: string, input: AnswerRequest): Promise<void> {
    await this.submitAnswer(await this.loadQuick(gameId, questionId), userId, input, { memberCount: 0, guest: true });
  }

  private async submitAnswer(
    q: Awaited<ReturnType<QuestionsService['load']>>,
    userId: string,
    input: AnswerRequest,
    opts: { memberCount: number; guest: boolean },
  ) {
    const groupId = q.groupId;
    const questionId = q.id;
    if (opts.guest && q.source !== 'QUICK') throw notFound('Question not found');
    if (q.status === 'WAITING') throw badRequest('QUESTION_NOT_OPEN', 'Reveal the question first');
    if (q.status === 'CLOSED') throw conflict('QUESTION_CLOSED', 'Voting is closed');

    const quickGameId = q.source === 'QUICK' ? q.quickGameId : null;
    const { limits, features } = await this.config.getPublicConfig();
    let choice: string[] | { text: string };
    if (q.type === 'WRITE') {
      // "Napiši odgovor" (PLAN §3.14): free text instead of option keys, no prediction, never in a quick game.
      if (quickGameId) throw badRequest('INVALID_CHOICE', 'Written answers are not available in a quick game');
      if (input.prediction) throw badRequest('INVALID_CHOICE', 'A written-answer question takes no prediction');
      const text = cleanWrittenText(input.text, limits.writeAnswerMaxLength);
      if (!text) throw badRequest('INVALID_CHOICE', `Write an answer of 1–${limits.writeAnswerMaxLength} characters`);
      await this.assertCleanText([text]);
      choice = { text };
    } else {
      choice = this.validateChoice(q, userId, [...new Set(input.choice)]);
    }
    const quickCap = quickGameId ? limits.quickCoinAnswersPerDay : undefined;
    // Prediction (PLAN §3.9): silently ignored where it does not apply (feature off, quick game, TEAMS).
    let prediction: string | null = null;
    if (input.prediction && features.predictions !== false && supportsPrediction(q)) {
      const keys = (q.options as unknown as StoredOption[]).map((o) => o.key);
      if (!keys.includes(input.prediction)) throw badRequest('INVALID_CHOICE', 'Unknown option in the prediction');
      prediction = input.prediction;
    }

    let coinsEarned = 0;
    let coinResult: CoinResult | null = null;
    let referral: Awaited<ReturnType<ReferralsService['qualifyOnAnswer']>> = null;
    let quickPlayers = 0;
    try {
      await this.prisma.$transaction(async (tx) => {
        if (quickGameId) {
          // Quick game (PLAN §3.7): answers are serialised on the game row, so the auto-close below is race-safe.
          const game = await lockQuickGame(tx, quickGameId);
          const fresh = await tx.groupQuestion.findUniqueOrThrow({ where: { id: q.id }, select: { status: true } });
          if (!game || game.status !== 'PLAYING' || game.currentQuestionId !== q.id || fresh.status !== 'OPEN') {
            throw conflict('QUESTION_CLOSED', 'Voting is closed');
          }
          if (opts.guest) {
            const player = await tx.quickGamePlayer.findUnique({
              where: { gameId_userId: { gameId: game.id, userId } },
              select: { guestNickname: true, removedAt: true },
            });
            if (!player?.guestNickname || player.removedAt) throw forbidden('NOT_A_MEMBER', 'You are not in this game');
          } else {
            // Answering joins the game.
            await tx.quickGamePlayer.createMany({ data: [{ gameId: game.id, userId }], skipDuplicates: true });
          }
        }
        const answer = await tx.answer.create({ data: { groupQuestionId: q.id, userId, choice, prediction } });
        await tx.groupQuestion.update({ where: { id: q.id }, data: { answersCount: { increment: 1 } }, select: { id: true } });
        const now = new Date();
        await tx.group.update({ where: { id: groupId }, data: { lastActivityAt: now } });
        if (quickGameId) {
          quickPlayers = await activePlayersCount(tx, quickGameId, groupId);
          // Every active player (members still in the group + guests not removed) voted -> results for everyone.
          if ((await pendingPlayersCount(tx, quickGameId, groupId, q.id)) === 0) {
            await tx.groupQuestion.update({ where: { id: q.id }, data: { status: 'CLOSED', closedAt: now } });
          }
          await tx.quickGame.update({ where: { id: quickGameId }, data: { lastActivityAt: now } });
        }
        // Guests (PLAN §3.12) earn nothing: no coins, no streak, no referral.
        if (opts.guest) return;
        const streak = isDailySlot(q) ? await this.bumpStreak(tx, q, userId) : null;

        // Coins (PLAN §7.1, §3.6): +1 every answer, +5 first answer of the day (question of the day only), streak bonus.
        const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { timezone: true, isPremium: true } });
        const reward = await this.coins.rewardAnswer(tx, {
          userId,
          answerId: answer.id,
          isDaily: isDailySlot(q),
          timezone: user.timezone,
          isPremium: user.isPremium,
          quickCap,
        });
        coinsEarned = reward.coins;
        coinResult = reward.result;
        if (streak) {
          const bonus = await this.coins.rewardStreak(tx, { userId, memberId: streak.memberId, streak: streak.streak, forDate: q.forDate });
          if (bonus?.applied) {
            coinsEarned += bonus.delta;
            coinResult = { balance: bonus.balance, delta: coinsEarned, applied: true };
          }
        }
        referral = await this.referrals.qualifyOnAnswer(tx, userId);
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw conflict('ALREADY_ANSWERED', 'You already voted on this question');
      }
      throw e;
    }

    const fresh = await this.load(groupId, questionId);
    this.realtime.toGroup(groupId, 'answer:new', {
      groupId,
      questionId: q.id,
      answersCount: fresh.answersCount,
      memberCount: quickGameId ? quickPlayers : opts.memberCount,
    });
    if (quickGameId) await emitQuickUpdated(this.prisma, this.realtime, quickGameId);
    if (coinResult) this.coins.notify(userId, coinResult, 'ANSWER');
    this.referrals.afterQualified(referral);
    return { fresh, coinsEarned };
  }

  /** 👍 / 👎 after voting (or on a closed question). Changing the vote moves the template's counters. */
  async rate(groupId: string, questionId: string, userId: string, input: RateRequest): Promise<Question> {
    const { group } = await this.access.requireMember(groupId, userId);
    const q = await this.load(groupId, questionId);
    await this.requireChatAccess(q, userId);

    await this.prisma.$transaction(async (tx) => {
      const prev = await tx.questionRating.findUnique({
        where: { groupQuestionId_userId: { groupQuestionId: q.id, userId } },
      });
      if (prev?.value === input.value) return;
      await tx.questionRating.upsert({
        where: { groupQuestionId_userId: { groupQuestionId: q.id, userId } },
        create: { groupQuestionId: q.id, templateId: q.templateId, userId, value: input.value },
        update: { value: input.value },
      });
      if (q.templateId) {
        const up = (input.value === 1 ? 1 : 0) - (prev?.value === 1 ? 1 : 0);
        const down = (input.value === -1 ? 1 : 0) - (prev?.value === -1 ? 1 : 0);
        await tx.questionTemplate.update({
          where: { id: q.templateId },
          data: { ratingUp: { increment: up }, ratingDown: { increment: down } },
        });
      }
    });
    return this.view(await this.load(groupId, questionId), userId, group.locale);
  }

  /** "Nudge them 👉": one push to everyone who hasn't voted yet, once per question per member (PLAN §4.5 D). */
  async nudge(groupId: string, questionId: string, userId: string): Promise<NudgeResult> {
    const { group, member } = await this.access.requireMember(groupId, userId);
    const q = await this.load(groupId, questionId);
    if (q.status === 'CLOSED') throw conflict('QUESTION_CLOSED', 'Voting is closed');
    // Quick game: everyone is together right now - no pushes.
    if (q.source === 'QUICK') throw conflict('INVALID_STATE', 'Nudges are not available in a quick game');
    const mine = await this.prisma.answer.findUnique({
      where: { groupQuestionId_userId: { groupQuestionId: q.id, userId } },
      select: { id: true },
    });
    if (!mine) throw badRequest('CHAT_LOCKED', 'Vote first');

    const targets = await this.prisma.groupMember.findMany({
      where: {
        groupId,
        leftAt: null,
        notifyReminders: true,
        userId: { not: userId },
        user: { answers: { none: { groupQuestionId: q.id } } },
      },
      select: { userId: true },
    });
    if (targets.length === 0) throw conflict('NOTHING_TO_NUDGE', 'Everyone already voted');
    if (!(await this.rateLimit.once(nudgeKey(q.id, userId), NUDGE_TTL_SEC))) {
      throw conflict('ALREADY_NUDGED', 'You already nudged them for this question');
    }

    await this.push.enqueue({
      kind: 'nudge',
      userIds: targets.map((t) => t.userId),
      vars: { group: group.name, name: member.nickname },
      data: { type: 'question', groupId, questionId: q.id },
    });
    return { nudged: targets.length };
  }

  // ───────────── Own question (PLAN §3.5, §4.9) ─────────────

  async askCustom(groupId: string, userId: string, input: CustomQuestionRequest): Promise<CustomQuestionResult> {
    const { group, member } = await this.access.requireMember(groupId, userId);
    const { prices, limits, features } = await this.config.getPublicConfig();
    if (features.customQuestions === false) throw badRequest('FEATURE_DISABLED', 'Own questions are off');
    if (group.memberCount < limits.minActiveMembers) throw conflict('GROUP_INACTIVE', 'The group needs more members first');
    if (input.kind === 'OPTIONS' && (!input.options || input.options.length < 2)) {
      throw badRequest('INVALID_CHOICE', 'Add 2–4 answers');
    }
    await this.assertCleanText([input.text, ...(input.options ?? [])]);

    const key = `custom:${userId}:${input.idempotencyKey}`;
    const done = await this.prisma.coinTransaction.findUnique({ where: { idempotencyKey: key } });
    if (done?.refId) return { questionId: done.refId, balance: done.balanceAfter };
    await this.rateLimit.hit(`custom:${userId}`, limits.customQuestionsPerDay, 86_400);

    const text = { en: input.text };
    const type = input.kind === 'MEMBERS' ? 'PICK_ONE' : input.kind === 'YES_NO' ? 'YES_NO' : 'OPTIONS';
    const options: TemplateOption[] | null =
      input.kind === 'OPTIONS'
        ? (input.options ?? []).map((label, i) => ({ key: `o${i + 1}`, emoji: null, label: { en: label } }))
        : null;

    let paid: CoinResult | null = null;
    const created = await this.prisma.$transaction(async (tx) => {
      const ctx = await this.dispatch.questionContext(tx, groupId);
      const rendered = renderQuestion({ type, text, options }, ctx.members);
      const q = await tx.groupQuestion.create({
        data: {
          groupId,
          customById: userId,
          source: 'CUSTOM',
          slotKey: `CUSTOM:${randomUUID()}`,
          forDate: ctx.forDate,
          status: 'WAITING',
          type,
          renderedText: rendered.text,
          options: rendered.options as unknown as Prisma.InputJsonValue,
          isAnonymous: input.isAnonymous,
          closesAt: ctx.closesAt,
        },
      });
      const charge = await this.coins.apply(tx, {
        userId,
        amount: -prices.customQuestion,
        reason: 'CUSTOM_QUESTION',
        refType: 'groupQuestion',
        refId: q.id,
        idempotencyKey: key,
      });
      paid = charge;
      await tx.group.update({ where: { id: groupId }, data: { lastActivityAt: new Date() } });
      return {
        q,
        balance: charge.balance,
        notify: ctx.group.members.filter((m) => m.notifyDaily && m.userId !== userId).map((m) => m.userId),
      };
    });

    if (paid) this.coins.notify(userId, paid, 'CUSTOM_QUESTION');
    this.realtime.toGroup(groupId, 'question:waiting', {
      groupId,
      questions: [{ questionId: created.q.id, slotKey: created.q.slotKey, kind: 'CUSTOM' }],
    });
    await this.push.enqueue({
      kind: 'customQuestion',
      userIds: created.notify,
      vars: { group: group.name, name: member.nickname },
      data: { type: 'questions', groupId },
    });
    return { questionId: created.q.id, balance: created.balance };
  }

  /** Banned-word filter (dashboard-managed list, all languages) for own questions and guest nicknames. */
  async assertCleanText(texts: string[]): Promise<void> {
    const words = await this.prisma.bannedWord.findMany({ select: { word: true } });
    if (words.length === 0) return;
    const haystack = texts.join(' ').toLocaleLowerCase();
    const tokens = new Set(haystack.split(/[^\p{L}\p{N}]+/u).filter(Boolean));
    for (const { word } of words) {
      const w = word.toLocaleLowerCase();
      if (w.includes(' ') ? haystack.includes(w) : tokens.has(w)) {
        throw badRequest('TEXT_NOT_ALLOWED', 'This text is not allowed');
      }
    }
  }

  // ───────────── Streak save (PLAN §7.1) ─────────────

  /** Buy back the streak lost at the last close (within limits.streakSaveHours). Premium profile: free once a month. */
  async saveStreak(groupId: string, userId: string): Promise<StreakSaveResult> {
    const { member: current } = await this.access.requireMember(groupId, userId);
    const { prices, limits, premium, features } = await this.config.getPublicConfig();
    if (features.streakSave === false) throw badRequest('FEATURE_DISABLED', 'Streak save is off');

    let paid: CoinResult | null = null;
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "GroupMember" WHERE id = ${current.id}::uuid FOR UPDATE`;
      const member = await tx.groupMember.findUniqueOrThrow({ where: { id: current.id } });
      const lostAt = member.lostStreakAt;
      if (!member.lostStreak || !member.lostStreakDate || !lostAt || lostAt.getTime() + limits.streakSaveHours * 3_600_000 < Date.now()) {
        throw conflict('STREAK_NOT_SAVABLE', 'There is no streak to save');
      }
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { isPremium: true } });
      let free = false;
      if (user.isPremium && premium.freeStreakSavesPerMonth > 0) {
        const now = new Date();
        const used = await tx.coinTransaction.count({
          where: {
            userId,
            reason: 'STREAK_SAVE',
            amount: 0,
            createdAt: { gte: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)) },
          },
        });
        free = used < premium.freeStreakSavesPerMonth;
      }
      const cost = free ? 0 : prices.streakSave;
      const charge = await this.coins.apply(tx, {
        userId,
        amount: -cost,
        reason: 'STREAK_SAVE',
        refType: 'groupMember',
        refId: member.id,
        idempotencyKey: `streak-save:${member.id}:${lostAt.toISOString()}`,
      });
      paid = charge;
      // Answered the new question already? Then the old run continues into it; otherwise the missed day counts as answered.
      const answeredSince = !!member.lastAnsweredDate && member.lastAnsweredDate > member.lostStreakDate;
      const streak = member.lostStreak + (answeredSince ? member.streak : 0);
      await tx.groupMember.update({
        where: { id: member.id },
        data: {
          streak,
          bestStreak: Math.max(member.bestStreak, streak),
          lastAnsweredDate: answeredSince ? member.lastAnsweredDate : member.lostStreakDate,
          lostStreak: null,
          lostStreakDate: null,
          lostStreakAt: null,
        },
      });
      return { streak, balance: charge.balance, paidCoins: cost };
    });
    if (paid) this.coins.notify(userId, paid, 'STREAK_SAVE');
    return result;
  }

  // ───────────── History ─────────────

  async history(groupId: string, userId: string, query: HistoryQuery): Promise<HistoryResponse> {
    const { group } = await this.access.requireMember(groupId, userId);
    const to = query.to ? parseDate(query.to) : localDate(group.timezone);
    let from = query.from ? parseDate(query.from) : addDays(to, -(HISTORY_DEFAULT_DAYS - 1));
    if (from > to) from = to;
    if ((to.getTime() - from.getTime()) / 86_400_000 > HISTORY_MAX_DAYS) from = addDays(to, -HISTORY_MAX_DAYS);

    const ctx = await this.viewContext(groupId, userId, group.locale);
    const rows = await this.prisma.groupQuestion.findMany({
      where: { groupId, forDate: { gte: from, lte: to }, source: NOT_QUICK },
      include: { groupPack: { include: { pack: true } }, answers: { where: { userId }, select: { id: true } } },
      orderBy: [{ forDate: 'desc' }, { openedAt: 'asc' }],
    });
    return {
      from: formatDate(from),
      to: formatDate(to),
      items: rows.map((q) => ({
        ...this.toSummary(q, q.answers.length > 0, ctx),
        forDate: formatDate(q.forDate),
        slotKey: q.slotKey,
        kind: kindOf(q),
        pack: q.groupPack ? this.packBrief(q.groupPack.pack, ctx.locales) : null,
      })),
    };
  }

  // ───────────── Written answers: "best answer" vote (PLAN §3.14) ─────────────

  /**
   * One like per member per WRITE question, stored in the liker's own answer row (`choice.likedAnswerId`), so only
   * members who answered can like. `answerId` = public id of someone else's answer; null = take my like back.
   * Only while the question is OPEN.
   */
  async likeWrittenAnswer(groupId: string, questionId: string, userId: string, answerId: string | null): Promise<Question> {
    const { group } = await this.access.requireMember(groupId, userId);
    const q = await this.load(groupId, questionId);
    if (q.type !== 'WRITE') throw notFound('Answer not found');
    if (q.status === 'WAITING') throw badRequest('QUESTION_NOT_OPEN', 'Reveal the question first');
    if (q.status === 'CLOSED') throw conflict('QUESTION_CLOSED', 'Voting is closed');
    await this.rateLimit.hit(`write-like:${userId}`, LIKES_PER_MINUTE, 60);

    const mine = await this.prisma.answer.findUnique({
      where: { groupQuestionId_userId: { groupQuestionId: q.id, userId } },
      select: { id: true },
    });
    if (!mine) throw badRequest('CHAT_LOCKED', 'Send your own answer first');

    let changed: number;
    if (answerId === null) {
      changed = await this.prisma.$executeRaw`
        UPDATE "Answer" a SET choice = a.choice - 'likedAnswerId'
        FROM "GroupQuestion" q
        WHERE a.id = ${mine.id}::uuid AND q.id = a."groupQuestionId" AND q.status = 'OPEN'`;
    } else {
      const targetId = maskAnswerId(answerId, env().JWT_ACCESS_SECRET);
      const target = await this.prisma.answer.findFirst({
        where: { id: targetId, groupQuestionId: q.id },
        select: { id: true, userId: true, choice: true },
      });
      const written = parseWritten(target?.choice);
      if (!target || !written || written.removed) throw notFound('Answer not found');
      if (target.userId === userId) throw badRequest('INVALID_CHOICE', 'You cannot pick your own answer');
      // One atomic statement: the like never overwrites a concurrent moderation of my own text, and it cannot land
      // after the question closed.
      changed = await this.prisma.$executeRaw`
        UPDATE "Answer" a SET choice = jsonb_set(a.choice, '{likedAnswerId}', to_jsonb(${target.id}::text))
        FROM "GroupQuestion" q
        WHERE a.id = ${mine.id}::uuid AND q.id = a."groupQuestionId" AND q.status = 'OPEN'`;
    }
    if (changed === 0) throw conflict('QUESTION_CLOSED', 'Voting is closed');

    // Same signal as a new vote: clients refetch the question (never who liked what).
    this.realtime.toGroup(groupId, 'answer:new', {
      groupId,
      questionId: q.id,
      answersCount: q.answersCount,
      memberCount: group.memberCount,
    });
    return this.view(await this.load(groupId, questionId), userId, group.locale);
  }

  /** Chat, rating: available once I voted or when the question is closed. */
  async requireChatAccess(q: Pick<GroupQuestion, 'id' | 'status'>, userId: string): Promise<void> {
    if (q.status === 'CLOSED') return;
    const mine = await this.prisma.answer.findUnique({
      where: { groupQuestionId_userId: { groupQuestionId: q.id, userId } },
      select: { id: true },
    });
    if (!mine) throw badRequest('CHAT_LOCKED', 'Vote first to join the conversation');
  }

  // ───────────── Internals ─────────────

  private validateChoice(q: QuestionWithPack & { template: { allowSelf: boolean } | null }, userId: string, choice: string[]) {
    const options = q.options as unknown as StoredOption[];

    if (q.type === 'TEAMS') {
      const { teams, assignees } = teamsParts(options);
      const assignment = parseAssignment(choice);
      const teamKeys = new Set(teams.map((t) => t.key));
      const valid =
        choice.length === assignees.length &&
        assignment.size === assignees.length &&
        assignees.every((a) => teamKeys.has(assignment.get(a.userId) ?? ''));
      if (!valid) throw badRequest('INVALID_CHOICE', 'Put every member in one of the two teams');
      return choice;
    }

    const multi = MULTI_SELECT_TYPES.includes(q.type);
    if (!multi && choice.length !== 1) throw badRequest('INVALID_CHOICE', 'Pick exactly one option');
    if (choice.length === 0) throw badRequest('INVALID_CHOICE', 'Pick at least one option');
    const keys = new Set(options.map((o) => o.key));
    if (choice.some((c) => !keys.has(c))) throw badRequest('INVALID_CHOICE', 'Unknown option');
    if (q.template && !q.template.allowSelf && choice.includes(userId)) {
      throw badRequest('INVALID_CHOICE', 'You cannot pick yourself here');
    }
    return choice;
  }

  /** Streak (PLAN §3.3): consecutive questions of the day answered (gaps without a question don't break it). */
  private async bumpStreak(
    tx: Prisma.TransactionClient,
    q: GroupQuestion,
    userId: string,
  ): Promise<{ memberId: string; streak: number } | null> {
    const member = await tx.groupMember.findUniqueOrThrow({ where: { groupId_userId: { groupId: q.groupId, userId } } });
    if (member.lastAnsweredDate && member.lastAnsweredDate.getTime() >= q.forDate.getTime()) return null;
    const previous = await tx.groupQuestion.findFirst({
      where: { groupId: q.groupId, slotKey: DAILY_SLOT, forDate: { lt: q.forDate } },
      orderBy: { forDate: 'desc' },
      select: { forDate: true },
    });
    const continues =
      !!previous && !!member.lastAnsweredDate && member.lastAnsweredDate.getTime() === previous.forDate.getTime();
    const streak = continues ? member.streak + 1 : 1;
    await tx.groupMember.update({
      where: { id: member.id },
      data: { streak, bestStreak: Math.max(member.bestStreak, streak), lastAnsweredDate: q.forDate },
    });
    return { memberId: member.id, streak };
  }

  private async load(groupId: string, questionId: string) {
    const q = await this.prisma.groupQuestion.findFirst({
      where: { id: questionId, groupId },
      include: {
        groupPack: { include: { pack: true } },
        quickGame: { include: { pack: true } },
        template: { select: { allowSelf: true } },
      },
    });
    if (!q) throw notFound('Question not found');
    return q;
  }

  /** Same as `load`, addressed by the quick game the question belongs to. */
  private async loadQuick(gameId: string, questionId: string) {
    const q = await this.prisma.groupQuestion.findFirst({
      where: { id: questionId, quickGameId: gameId },
      include: {
        groupPack: { include: { pack: true } },
        quickGame: { include: { pack: true } },
        template: { select: { allowSelf: true } },
      },
    });
    if (!q) throw notFound('Question not found');
    return q;
  }

  private async viewContext(groupId: string, userId: string, groupLocale: string): Promise<ViewContext> {
    const [user, members] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: userId }, select: { locale: true } }),
      this.prisma.groupMember.findMany({
        where: { groupId },
        select: { userId: true, nickname: true, leftAt: true, user: { select: { avatarUrl: true } } },
      }),
    ]);
    return {
      userId,
      // No such user (spectator of a quick game's TV screen, PLAN §3.17): the group's language.
      locales: user ? [normalizeLocale(user.locale), groupLocale] : [groupLocale],
      people: new Map(members.map((m) => [m.userId, { userId: m.userId, nickname: m.nickname, avatarUrl: m.user.avatarUrl }])),
      activeUserIds: members.filter((m) => !m.leftAt).map((m) => m.userId),
    };
  }

  private person(ctx: ViewContext, userId: string, fallbackNickname = '?'): MemberLite {
    return ctx.people.get(userId) ?? { userId, nickname: fallbackNickname, avatarUrl: null };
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

  private toSummary(q: GroupQuestion, answeredByMe: boolean, ctx: ViewContext): QuestionSummary {
    return {
      id: q.id,
      status: q.status,
      type: q.type,
      text: q.status === 'WAITING' ? null : pickText(q.renderedText, ...ctx.locales),
      isAnonymous: q.isAnonymous,
      answersCount: q.answersCount,
      answeredByMe,
      revealedBy: q.revealedById ? this.person(ctx, q.revealedById) : null,
      messagesCount: q.messagesCount,
      author: q.customById ? this.person(ctx, q.customById) : null,
      ai: q.source === 'AI',
    };
  }

  private toOption(o: StoredOption, ctx: ViewContext): QuestionOption {
    switch (o.kind) {
      case 'member': {
        const p = this.person(ctx, o.userId, o.nickname);
        return { key: o.key, kind: 'member', label: p.nickname, emoji: null, userId: o.userId, avatarUrl: p.avatarUrl, members: [] };
      }
      case 'team': {
        const members = o.members.map((m) => this.person(ctx, m.userId, m.nickname));
        return {
          key: o.key,
          kind: 'team',
          label: members.map((m) => m.nickname).join(' & '),
          emoji: null,
          userId: null,
          avatarUrl: null,
          members,
        };
      }
      default:
        return { key: o.key, kind: 'option', label: pickText(o.label, ...ctx.locales), emoji: o.emoji, userId: null, avatarUrl: null, members: [] };
    }
  }

  private async view(q: QuestionWithPack, userId: string, groupLocale: string): Promise<Question> {
    const ctx = await this.viewContext(q.groupId, userId, groupLocale);
    const { limits, features } = await this.config.getPublicConfig();
    const waiting = q.status === 'WAITING';
    const stored = q.options as unknown as StoredOption[];
    const isTeams = q.type === 'TEAMS';
    const { teams, assignees } = isTeams ? teamsParts(stored) : { teams: stored, assignees: [] };

    const [answers, rating] = await Promise.all([
      waiting
        ? Promise.resolve(
            [] as {
              id: string;
              userId: string;
              choice: unknown;
              prediction: string | null;
              predictionCorrect: boolean | null;
              createdAt: Date;
            }[],
          )
        : this.prisma.answer.findMany({
            where: { groupQuestionId: q.id },
            select: { id: true, userId: true, choice: true, prediction: true, predictionCorrect: true, createdAt: true },
          }),
      this.prisma.questionRating.findUnique({
        where: { groupQuestionId_userId: { groupQuestionId: q.id, userId } },
        select: { value: true },
      }),
    ]);
    const mine = answers.find((a) => a.userId === userId);
    const isWrite = q.type === 'WRITE';
    // WRITE (PLAN §3.14): `choice` is `{ text }`, not option keys — the text is returned in `writtenAnswers`.
    const myAnswer = mine ? (Array.isArray(mine.choice) ? (mine.choice as string[]) : []) : null;
    const answered = new Set(answers.map((a) => a.userId));
    // Quick game: the players (members still in the group + guests not removed, PLAN §3.12) are who is expected to
    // vote, not the whole group. Guests are shown under their guest nickname.
    let eligibleIds = ctx.activeUserIds;
    if (q.quickGameId) {
      const players = await this.prisma.quickGamePlayer.findMany({
        where: { gameId: q.quickGameId },
        orderBy: { joinedAt: 'asc' },
        select: { userId: true, guestNickname: true, removedAt: true },
      });
      const members = new Set(ctx.activeUserIds);
      for (const p of players) {
        if (p.guestNickname && !ctx.people.has(p.userId)) {
          ctx.people.set(p.userId, { userId: p.userId, nickname: p.guestNickname, avatarUrl: null });
        }
      }
      eligibleIds = players.filter((p) => isActivePlayer(p, members.has(p.userId))).map((p) => p.userId);
    }
    // Hot seat (PLAN §3.8): the target's own answer is the "right" one — shown once the question is closed.
    const hotSeatTarget = q.quickGame?.mode === 'HOT_SEAT' ? (q.quickGame.targetUserId ?? null) : null;
    const hotSeat: Question['hotSeat'] = hotSeatTarget
      ? {
          member: this.person(ctx, hotSeatTarget),
          answer:
            q.status === 'CLOSED' ? ((answers.find((a) => a.userId === hotSeatTarget)?.choice as string[] | undefined) ?? null) : null,
        }
      : null;
    const notAnswered = eligibleIds.filter((id) => !answered.has(id)).map((id) => this.person(ctx, id));

    let results: Question['results'] = null;
    let writtenAnswers: Question['writtenAnswers'] = null;
    if (myAnswer || q.status === 'CLOSED') {
      const voters = (ids: string[]) => ids.map((id) => this.person(ctx, id));
      if (isWrite) {
        // Same rule as an anonymous aggregate: with too few answers it is obvious who wrote what.
        const hidden = q.isAnonymous && answers.length < limits.anonymousResultsMinVotes;
        results = {
          totalVotes: answers.length,
          hidden,
          minVotesToShow: q.isAnonymous ? limits.anonymousResultsMinVotes : 0,
          options: [],
          winnerKeys: [],
          notAnswered,
          teamSplit: [],
        };
        const secret = env().JWT_ACCESS_SECRET;
        writtenAnswers = buildWrittenAnswers(answers, {
          viewerId: userId,
          isAnonymous: q.isAnonymous,
          closed: q.status === 'CLOSED',
          onlyMine: hidden,
          publicId: (id) => maskAnswerId(id, secret),
        }).map(({ authorId, createdAt, ...a }) => ({
          ...a,
          author: authorId ? this.person(ctx, authorId) : null,
          createdAt: createdAt?.toISOString() ?? null,
        }));
      } else if (isTeams) {
        const t = tallyTeams(
          teams.map((o) => o.key),
          assignees.map((a) => a.userId),
          answers.map((a) => ({ userId: a.userId, assignment: parseAssignment(a.choice as string[]) })),
        );
        results = {
          totalVotes: t.totalVotes,
          hidden: false,
          minVotesToShow: 0,
          options: t.options.map((o) => ({ key: o.key, votes: o.votes, percent: o.percent, voters: voters(o.voterIds) })),
          winnerKeys: [],
          notAnswered,
          teamSplit: t.split.map((s) => ({ ...this.person(ctx, s.userId), teamKey: s.teamKey, percent: s.percent })),
        };
      } else {
        const t = tally(
          stored,
          answers.map((a) => ({ userId: a.userId, choice: Array.isArray(a.choice) ? (a.choice as string[]) : [] })),
          { isAnonymous: q.isAnonymous, anonymousMinVotes: limits.anonymousResultsMinVotes },
        );
        results = {
          totalVotes: t.totalVotes,
          hidden: t.hidden,
          minVotesToShow: q.isAnonymous ? limits.anonymousResultsMinVotes : 0,
          options: t.options.map((o) => ({ key: o.key, votes: o.votes, percent: o.percent, voters: voters(o.voterIds) })),
          winnerKeys: t.winnerKeys,
          notAnswered,
          teamSplit: [],
        };
      }
    }

    // Predictions (PLAN §3.9): mine + the outcome; the aggregate only once scored and the results are visible.
    const predictionSettled = !!q.predictionsSettledAt;
    const predicted = answers.filter((a) => a.prediction !== null);
    const predictionStats =
      predictionSettled && supportsPrediction(q) && results && !results.hidden
        ? { total: predicted.length, correct: predicted.filter((a) => a.predictionCorrect === true).length }
        : null;

    const chatUnlocked = !!myAnswer || q.status === 'CLOSED';
    const othersPending = notAnswered.some((m) => m.userId !== userId);
    const canNudge =
      !!myAnswer &&
      q.status !== 'CLOSED' &&
      q.source !== 'QUICK' &&
      othersPending &&
      !(await this.rateLimit.wasClaimed(nudgeKey(q.id, userId)));

    return {
      id: q.id,
      groupId: q.groupId,
      slotKey: q.slotKey,
      kind: kindOf(q),
      forDate: formatDate(q.forDate),
      status: q.status,
      type: q.type,
      text: waiting ? null : pickText(q.renderedText, ...ctx.locales),
      isAnonymous: q.isAnonymous,
      multiSelect: MULTI_SELECT_TYPES.includes(q.type),
      options: waiting ? [] : teams.map((o) => this.toOption(o, ctx)),
      pack: q.groupPack
        ? this.packBrief(q.groupPack.pack, ctx.locales)
        : q.quickGame
          ? this.packBrief(q.quickGame.pack, ctx.locales)
          : null,
      revealedBy: q.revealedById ? this.person(ctx, q.revealedById) : null,
      revealedAt: q.revealedAt?.toISOString() ?? null,
      closesAt: q.closesAt?.toISOString() ?? null,
      answersCount: q.answersCount,
      eligibleCount: eligibleIds.length,
      myAnswer,
      results,
      assignees: waiting ? [] : assignees.map((a) => this.person(ctx, a.userId, a.nickname)),
      myRating: rating?.value ?? 0,
      messagesCount: q.messagesCount,
      chatUnlocked,
      canNudge,
      author: q.customById ? this.person(ctx, q.customById) : null,
      ai: q.source === 'AI',
      quickGameId: q.quickGameId,
      canPredict: features.predictions !== false && supportsPrediction(q),
      myPrediction: mine?.prediction ?? null,
      predictionCorrect: mine?.predictionCorrect ?? null,
      predictionSettled,
      predictionStats,
      hotSeat,
      writtenAnswers,
    };
  }
}
