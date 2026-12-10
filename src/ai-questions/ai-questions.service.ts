import { HttpException, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { Prisma, type Group } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { GroupAccessService } from '../groups/group-access.service.js';
import { PushQueue } from '../push/push.queue.js';
import { RealtimeEmitter } from '../realtime/realtime.emitter.js';
import { RateLimitService } from '../redis/rate-limit.service.js';
import { REDIS } from '../redis/redis.constants.js';
import { badRequest, conflict, type ErrorCode } from '../common/errors.js';
import { normalizeLocale, pickText } from '../common/i18n.js';
import { CoinsService, type CoinResult } from '../economy/coins.service.js';
import { DispatchService } from '../questions/dispatch.service.js';
import { renderQuestion, type RenderMember, type StoredOption, type TemplateOption } from '../questions/render.js';
import type { I18nText } from '../common/i18n.js';
import { AiCallError, AiClient } from '../ai/ai-client.js';
import { MAX_OWN_QUESTIONS, buildAiPrompt } from './ai-questions.prompt.js';
import { MIN_VALID_QUESTIONS, OPTION_MAX_LENGTH, validateAiQuestions, type DraftQuestion } from './ai-questions.validate.js';
import type {
  AiQuestionsConfirmRequest,
  AiQuestionsConfirmResult,
  AiQuestionsPreview,
  AiQuestionsStatus,
} from './ai-questions.schemas.js';

const DRAFT_TTL_SEC = 30 * 60;
const WEEK_MS = 7 * 86_400_000;
/** Premium group: this many batches per 7 days cost nothing (PLAN §3.15). */
const PREMIUM_FREE_BATCHES_PER_WEEK = 1;
/** Every attempt (also failed / rejected ones, which are free for the user) calls the provider — cap them per group. */
const ATTEMPTS_PER_DAY = 6;
/** CoinTransaction.refType of a confirmed batch; refId = groupId (a zero amount marks the premium free batch). */
const LEDGER_REF = 'aiQuestions';

interface Draft {
  groupId: string;
  userId: string;
  questions: DraftQuestion[];
}

const draftKey = (draftId: string) => `ai:draft:${draftId}`;
/** AI questions fill own-question slots; the draft id in the key makes a confirmed draft findable (idempotent retry). */
const slotPrefix = (draftId: string) => `CUSTOM:${draftId}:`;
const httpError = (status: HttpStatus, code: ErrorCode, message: string) => new HttpException({ code, message }, status);

/**
 * "Pitanja o vašoj ekipi (AI)" — PLAN §3.15. Preview generates a draft (nothing is charged, nothing is queued);
 * confirm charges the batch and queues the kept questions like the group's own questions, with `source = AI`.
 */
@Injectable()
export class AiQuestionsService {
  private readonly logger = new Logger(AiQuestionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GroupAccessService,
    private readonly config: AppConfigService,
    private readonly ai: AiClient,
    private readonly coins: CoinsService,
    private readonly dispatch: DispatchService,
    private readonly realtime: RealtimeEmitter,
    private readonly push: PushQueue,
    private readonly rateLimit: RateLimitService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async status(groupId: string, userId: string): Promise<AiQuestionsStatus> {
    const { group } = await this.access.requireMember(groupId, userId);
    const { prices, limits, features } = await this.config.getPublicConfig();
    const since = new Date(Date.now() - WEEK_MS);
    const [used, free, queued] = await Promise.all([
      this.generationsSince(this.prisma, groupId, since),
      this.freeAvailable(this.prisma, group, since),
      this.prisma.groupQuestion.count({ where: { groupId, source: 'AI', status: { not: 'CLOSED' } } }),
    ]);
    return {
      enabled: features.aiQuestions === true,
      price: prices.aiQuestions,
      free,
      batchSize: limits.aiQuestionsPerBatch,
      generationsLeft: Math.max(0, limits.aiGenerationsPerWeek - used),
      queued,
    };
  }

  async preview(groupId: string, userId: string): Promise<AiQuestionsPreview> {
    const { group } = await this.access.requireAdmin(groupId, userId);
    const { prices, limits, features } = await this.config.getPublicConfig();
    // The flag is already false when the server has no provider key (AppConfigService).
    if (features.aiQuestions !== true) throw badRequest('FEATURE_DISABLED', 'AI questions are not available');
    if (group.memberCount < limits.minActiveMembers) throw conflict('GROUP_INACTIVE', 'The group needs more members first');

    const since = new Date(Date.now() - WEEK_MS);
    if ((await this.generationsSince(this.prisma, groupId, since)) >= limits.aiGenerationsPerWeek) {
      throw conflict('AI_LIMIT_REACHED', 'This group used all its AI batches for this week');
    }
    const free = await this.freeAvailable(this.prisma, group, since);
    if (!free) {
      const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { coinBalance: true } });
      if (user.coinBalance < prices.aiQuestions) {
        throw conflict('INSUFFICIENT_COINS', `Needs ${prices.aiQuestions} coins, has ${user.coinBalance}`);
      }
    }
    await this.rateLimit.hit(`ai-questions:${groupId}`, ATTEMPTS_PER_DAY, 86_400);

    // Everything the model gets (PLAN §3.15): name, tone, language, nicknames, the group's own best-rated questions.
    const [members, ownQuestions, banned] = await Promise.all([
      this.prisma.groupMember.findMany({ where: { groupId, leftAt: null }, select: { nickname: true }, orderBy: { joinedAt: 'asc' } }),
      this.bestOwnQuestions(groupId, group.locale),
      this.prisma.bannedWord.findMany({ select: { word: true } }),
    ]);
    const nicknames = members.map((m) => m.nickname);
    const count = limits.aiQuestionsPerBatch;
    const prompt = buildAiPrompt({
      groupName: group.name,
      tone: group.tone,
      locale: normalizeLocale(group.locale),
      nicknames,
      ownQuestions,
      count,
      maxLength: limits.customQuestionMaxLength,
      optionMaxLength: OPTION_MAX_LENGTH,
    });

    let completion;
    try {
      completion = await this.ai.generateQuestions(prompt);
    } catch (err) {
      const usage = err instanceof AiCallError ? err.usage : { model: null, inputTokens: 0, outputTokens: 0 };
      if (!(err instanceof AiCallError)) this.logger.error(`AI generation crashed: ${(err as Error).message}`);
      await this.prisma.aiGeneration.create({ data: { groupId, userId, status: 'FAILED', ...usage } });
      throw httpError(HttpStatus.SERVICE_UNAVAILABLE, 'AI_GENERATION_FAILED', 'Could not generate questions right now — nothing was charged');
    }
    const usage = { model: completion.model, inputTokens: completion.inputTokens, outputTokens: completion.outputTokens };

    const questions = validateAiQuestions(completion.output, {
      count,
      maxLength: limits.customQuestionMaxLength,
      bannedWords: banned.map((b) => b.word),
      nicknames,
    });
    if (questions.length < Math.min(MIN_VALID_QUESTIONS, count)) {
      await this.prisma.aiGeneration.create({ data: { groupId, userId, status: 'REJECTED', questionCount: questions.length, ...usage } });
      throw httpError(HttpStatus.UNPROCESSABLE_ENTITY, 'AI_GENERATION_REJECTED', 'The generated questions did not pass the checks — nothing was charged');
    }

    const generation = await this.prisma.aiGeneration.create({
      data: { groupId, userId, status: 'OK', questionCount: questions.length, ...usage },
    });
    const draft: Draft = { groupId, userId, questions };
    await this.redis.set(draftKey(generation.id), JSON.stringify(draft), 'EX', DRAFT_TTL_SEC);
    return {
      draftId: generation.id,
      questions,
      price: prices.aiQuestions,
      free,
      expiresAt: new Date(Date.now() + DRAFT_TTL_SEC * 1000).toISOString(),
    };
  }

  async confirm(groupId: string, userId: string, input: AiQuestionsConfirmRequest): Promise<AiQuestionsConfirmResult> {
    const { group } = await this.access.requireAdmin(groupId, userId);
    const { prices, features } = await this.config.getPublicConfig();

    // A retry of a confirm that already went through answers the same, whatever happened to the draft or the flag.
    const key = `ai-questions:${userId}:${input.idempotencyKey}`;
    const repeated = await this.confirmedResult(this.prisma, groupId, input.draftId, key);
    if (repeated) return repeated;

    if (features.aiQuestions !== true) throw badRequest('FEATURE_DISABLED', 'AI questions are not available');
    const draft = await this.loadDraft(input.draftId);
    if (!draft || draft.groupId !== groupId || draft.userId !== userId) {
      throw conflict('AI_DRAFT_EXPIRED', 'This draft is gone — generate the questions again');
    }
    const wanted = new Set(input.keys);
    const kept = draft.questions.filter((q) => wanted.has(q.key));
    if (kept.length === 0 || kept.length !== wanted.size) throw badRequest('INVALID_CHOICE', 'Unknown question key');

    let paid: CoinResult | null = null;
    const result = await this.prisma.$transaction(async (tx) => {
      // One confirm per group at a time: the free batch and "this draft is already queued" are decided under this lock.
      await tx.$queryRaw`SELECT id FROM "Group" WHERE id = ${groupId}::uuid FOR UPDATE`;
      const already = await tx.groupQuestion.count({ where: { groupId, slotKey: { startsWith: slotPrefix(input.draftId) } } });
      if (already > 0) {
        const done = await this.confirmedResult(tx, groupId, input.draftId, key);
        if (done) return { ...done, created: [] as { id: string; slotKey: string }[], notify: [] as string[] };
        throw conflict('INVALID_STATE', 'This draft was already confirmed');
      }

      const ctx = await this.dispatch.questionContext(tx, groupId);
      const free = await this.freeAvailable(tx, ctx.group, new Date(Date.now() - WEEK_MS));
      const cost = free ? 0 : prices.aiQuestions;

      const created: { id: string; slotKey: string }[] = [];
      for (const q of kept) {
        const rendered = renderDraft(q, ctx.members);
        const row = await tx.groupQuestion.create({
          data: {
            groupId,
            // No author: nobody in the group wrote it. Who asked for the batch is in AiGeneration.
            source: 'AI',
            slotKey: `${slotPrefix(input.draftId)}${q.key}`,
            forDate: ctx.forDate,
            status: 'WAITING',
            type: q.type,
            renderedText: rendered.text,
            options: rendered.options as unknown as Prisma.InputJsonValue,
            isAnonymous: false,
            closesAt: ctx.closesAt,
          },
          select: { id: true, slotKey: true },
        });
        created.push(row);
      }
      const charge = await this.coins.apply(tx, {
        userId,
        amount: cost === 0 ? 0 : -cost,
        reason: 'AI_QUESTIONS',
        refType: LEDGER_REF,
        refId: groupId,
        idempotencyKey: key,
      });
      paid = charge;
      await tx.group.update({ where: { id: groupId }, data: { lastActivityAt: new Date() } });
      return {
        questionIds: created.map((c) => c.id),
        balance: charge.balance,
        paidCoins: cost,
        created,
        notify: ctx.group.members.filter((m) => m.notifyDaily && m.userId !== userId).map((m) => m.userId),
      };
    });

    await this.redis.del(draftKey(input.draftId)).catch(() => undefined);
    if (result.created.length > 0) {
      if (paid) this.coins.notify(userId, paid, 'AI_QUESTIONS');
      this.realtime.toGroup(groupId, 'question:waiting', {
        groupId,
        questions: result.created.map((c) => ({ questionId: c.id, slotKey: c.slotKey, kind: 'CUSTOM' as const })),
      });
      await this.push.enqueue({
        kind: 'aiQuestions',
        userIds: result.notify,
        vars: { group: group.name },
        data: { type: 'questions', groupId },
      });
    }
    return { questionIds: result.questionIds, balance: result.balance, paidCoins: result.paidCoins };
  }

  // ───────────── helpers ─────────────

  /** Successful generations count against the weekly limit, confirmed or not (each one is a paid provider call). */
  private generationsSince(db: Prisma.TransactionClient | PrismaService, groupId: string, since: Date): Promise<number> {
    return db.aiGeneration.count({ where: { groupId, status: 'OK', createdAt: { gte: since } } });
  }

  private async freeAvailable(
    db: Prisma.TransactionClient | PrismaService,
    group: Pick<Group, 'id' | 'isPremium'>,
    since: Date,
  ): Promise<boolean> {
    if (!group.isPremium) return false;
    const used = await db.coinTransaction.count({
      where: { reason: 'AI_QUESTIONS', amount: 0, refType: LEDGER_REF, refId: group.id, createdAt: { gte: since } },
    });
    return used < PREMIUM_FREE_BATCHES_PER_WEEK;
  }

  /** The ledger row of this idempotency key + the questions of the draft = an already confirmed batch. */
  private async confirmedResult(
    db: Prisma.TransactionClient | PrismaService,
    groupId: string,
    draftId: string,
    idempotencyKey: string,
  ): Promise<AiQuestionsConfirmResult | null> {
    const done = await db.coinTransaction.findUnique({ where: { idempotencyKey } });
    if (!done) return null;
    const rows = await db.groupQuestion.findMany({
      where: { groupId, slotKey: { startsWith: slotPrefix(draftId) } },
      select: { id: true },
      orderBy: { slotKey: 'asc' },
    });
    return { questionIds: rows.map((r) => r.id), balance: done.balanceAfter, paidCoins: -done.amount || 0 };
  }

  private async loadDraft(draftId: string): Promise<Draft | null> {
    const raw = await this.redis.get(draftKey(draftId));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as Draft;
    } catch {
      return null;
    }
  }

  /** Texts (only texts) of the questions members wrote themselves, best rated first. */
  private async bestOwnQuestions(groupId: string, locale: string): Promise<string[]> {
    const rows = await this.prisma.groupQuestion.findMany({
      where: { groupId, source: 'CUSTOM' },
      select: { renderedText: true, createdAt: true, ratings: { select: { value: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return rows
      .map((r) => ({ text: pickText(r.renderedText, locale), score: r.ratings.reduce((s, x) => s + x.value, 0), at: r.createdAt.getTime() }))
      .filter((r) => r.text && r.score >= 0)
      .sort((a, b) => b.score - a.score || b.at - a.at)
      .slice(0, MAX_OWN_QUESTIONS)
      .map((r) => r.text);
  }
}

/** A draft question as a stored GroupQuestion — the same shape own questions get (text under `en`, like them). */
export function renderDraft(q: DraftQuestion, members: RenderMember[]): { text: I18nText; options: StoredOption[] } {
  const text = { en: q.text };
  // WRITE: everyone types an answer, there is nothing to pick from.
  if (q.type === 'WRITE') return { text, options: [] };
  const options: TemplateOption[] | null = q.options?.length
    ? q.options.map((label, i) => ({ key: `o${i + 1}`, emoji: null, label: { en: label } }))
    : null;
  return renderQuestion({ type: q.type, text, options }, members);
}
