import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { GroupAccessService } from '../groups/group-access.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { PushQueue } from '../push/push.queue.js';
import { RealtimeEmitter } from '../realtime/realtime.emitter.js';
import { RateLimitService } from '../redis/rate-limit.service.js';
import { badRequest, forbidden, notFound } from '../common/errors.js';
import { isAllowedGifUrl } from '../gifs/gif-hosts.js';
import type { ChatMessage, MessagePage, MessagesQuery, ReactionResult, SendMessageRequest } from './chat.schemas.js';

const PAGE = 50;
const CHAT_PER_MINUTE = 20;
/** One chat push per recipient per question every 10 minutes. */
const CHAT_PUSH_COOLDOWN_SEC = 600;

const messageInclude = {
  user: { select: { id: true, avatarUrl: true } },
  replyTo: { select: { id: true, text: true, gifUrl: true, deletedAt: true, userId: true } },
  reactions: { select: { emoji: true, userId: true } },
} satisfies Prisma.MessageInclude;

type MessageRow = Prisma.MessageGetPayload<{ include: typeof messageInclude }>;

/** Chat under a question (PLAN §4.5 D): opens after my vote, stays open after the question closes. */
@Injectable()
export class ChatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GroupAccessService,
    private readonly questions: QuestionsService,
    private readonly realtime: RealtimeEmitter,
    private readonly push: PushQueue,
    private readonly rateLimit: RateLimitService,
  ) {}

  async list(groupId: string, questionId: string, userId: string, query: MessagesQuery): Promise<MessagePage> {
    await this.access.requireMember(groupId, userId);
    const q = await this.loadQuestion(groupId, questionId);
    await this.questions.requireChatAccess(q, userId);

    const limit = query.limit ?? PAGE;
    let cursor: { createdAt: Date; id: string } | null = null;
    if (query.before) {
      cursor = await this.prisma.message.findFirst({
        where: { id: query.before, groupQuestionId: q.id },
        select: { createdAt: true, id: true },
      });
    }
    const rows = await this.prisma.message.findMany({
      where: {
        groupQuestionId: q.id,
        ...(cursor
          ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] }
          : {}),
      },
      include: messageInclude,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const nicknames = await this.nicknames(groupId);
    const page = rows.slice(0, limit).reverse();
    return { items: page.map((m) => this.toDto(m, userId, nicknames)), hasMore: rows.length > limit };
  }

  async send(groupId: string, questionId: string, userId: string, input: SendMessageRequest): Promise<ChatMessage> {
    const { group, member } = await this.access.requireMember(groupId, userId);
    const q = await this.loadQuestion(groupId, questionId);
    await this.questions.requireChatAccess(q, userId);
    await this.rateLimit.hit(`chat:${userId}`, CHAT_PER_MINUTE, 60);

    const text = input.text?.trim() || null;
    if (!text && !input.gif) throw badRequest('MESSAGE_EMPTY', 'Write something or pick a GIF');
    if (input.gif && !isAllowedGifUrl(input.gif.url)) throw badRequest('INVALID_GIF', 'GIF host not allowed');

    let replyTo: { id: string; userId: string | null } | null = null;
    if (input.replyToId) {
      replyTo = await this.prisma.message.findFirst({
        where: { id: input.replyToId, groupQuestionId: q.id },
        select: { id: true, userId: true },
      });
      if (!replyTo) throw notFound('Message not found');
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const m = await tx.message.create({
        data: {
          groupQuestionId: q.id,
          userId,
          text,
          gifUrl: input.gif?.url ?? null,
          gifProvider: input.gif?.provider ?? null,
          gifWidth: input.gif?.width ?? null,
          gifHeight: input.gif?.height ?? null,
          replyToId: replyTo?.id ?? null,
        },
        include: messageInclude,
      });
      await tx.groupQuestion.update({ where: { id: q.id }, data: { messagesCount: { increment: 1 } } });
      await tx.group.update({ where: { id: groupId }, data: { lastActivityAt: new Date() } });
      return m;
    });

    const nicknames = await this.nicknames(groupId);
    const forSocket = this.toDto(created, null, nicknames);
    this.realtime.toGroup(groupId, 'message:new', { groupId, questionId: q.id, message: forSocket });
    await this.notify(groupId, group.name, q.id, userId, member.nickname, text ?? 'GIF', replyTo?.userId ?? null);
    return this.toDto(created, userId, nicknames);
  }

  async remove(messageId: string, userId: string): Promise<void> {
    const m = await this.prisma.message.findUnique({
      where: { id: messageId },
      select: { id: true, userId: true, deletedAt: true, groupQuestion: { select: { id: true, groupId: true } } },
    });
    if (!m) throw notFound('Message not found');
    await this.access.requireMember(m.groupQuestion.groupId, userId);
    if (m.userId !== userId) throw forbidden('NOT_YOURS', 'You can only delete your own messages');
    if (m.deletedAt) return;
    await this.prisma.$transaction([
      this.prisma.message.update({ where: { id: m.id }, data: { deletedAt: new Date(), text: null, gifUrl: null, gifProvider: null, gifWidth: null, gifHeight: null } }),
      this.prisma.messageReaction.deleteMany({ where: { messageId: m.id } }),
      this.prisma.groupQuestion.update({ where: { id: m.groupQuestion.id }, data: { messagesCount: { decrement: 1 } } }),
    ]);
    this.realtime.toGroup(m.groupQuestion.groupId, 'message:deleted', {
      groupId: m.groupQuestion.groupId,
      questionId: m.groupQuestion.id,
      messageId: m.id,
    });
  }

  /** Toggles my reaction with this emoji. */
  async react(messageId: string, userId: string, emoji: string): Promise<ReactionResult> {
    const m = await this.prisma.message.findUnique({
      where: { id: messageId },
      select: { id: true, deletedAt: true, groupQuestion: { select: { id: true, groupId: true, status: true } } },
    });
    if (!m || m.deletedAt) throw notFound('Message not found');
    await this.access.requireMember(m.groupQuestion.groupId, userId);
    await this.questions.requireChatAccess(m.groupQuestion, userId);
    await this.rateLimit.hit(`react:${userId}`, 60, 60);

    const existing = await this.prisma.messageReaction.findUnique({
      where: { messageId_userId_emoji: { messageId, userId, emoji } },
    });
    if (existing) await this.prisma.messageReaction.delete({ where: { id: existing.id } });
    else {
      try {
        await this.prisma.messageReaction.create({ data: { messageId, userId, emoji } });
      } catch (e) {
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      }
    }

    const all = await this.prisma.messageReaction.findMany({ where: { messageId }, select: { emoji: true, userId: true } });
    const reactions = summarize(all, userId);
    this.realtime.toGroup(m.groupQuestion.groupId, 'message:reaction', {
      groupId: m.groupQuestion.groupId,
      questionId: m.groupQuestion.id,
      messageId,
      userId,
      emoji,
      removed: !!existing,
      reactions: reactions.map(({ emoji: e, count }) => ({ emoji: e, count })),
    });
    return { messageId, reactions };
  }

  // ───────────── Internals ─────────────

  private async loadQuestion(groupId: string, questionId: string) {
    const q = await this.prisma.groupQuestion.findFirst({
      where: { id: questionId, groupId },
      select: { id: true, status: true },
    });
    if (!q) throw notFound('Question not found');
    return q;
  }

  private async nicknames(groupId: string): Promise<Map<string, string>> {
    // Deleted accounts are left out: their messages show as "deleted user" (author null).
    const rows = await this.prisma.groupMember.findMany({
      where: { groupId, user: { deletedAt: null } },
      select: { userId: true, nickname: true },
    });
    return new Map(rows.map((r) => [r.userId, r.nickname]));
  }

  private toDto(m: MessageRow, viewerId: string | null, nicknames: Map<string, string>): ChatMessage {
    const deleted = !!m.deletedAt;
    return {
      id: m.id,
      questionId: m.groupQuestionId,
      author: m.user && nicknames.has(m.user.id)
        ? { userId: m.user.id, nickname: nicknames.get(m.user.id) ?? '?', avatarUrl: m.user.avatarUrl }
        : null,
      text: deleted ? null : m.text,
      gif: !deleted && m.gifUrl ? { url: m.gifUrl, provider: m.gifProvider ?? 'unknown', width: m.gifWidth, height: m.gifHeight } : null,
      replyTo: m.replyTo
        ? {
            id: m.replyTo.id,
            authorNickname: m.replyTo.userId ? (nicknames.get(m.replyTo.userId) ?? null) : null,
            text: m.replyTo.deletedAt ? null : (m.replyTo.text?.slice(0, 140) ?? null),
            hasGif: !m.replyTo.deletedAt && !!m.replyTo.gifUrl,
          }
        : null,
      reactions: summarize(m.reactions, viewerId),
      deleted,
      createdAt: m.createdAt.toISOString(),
    };
  }

  /** Chat push (PLAN §8): to members who can see the chat, throttled per recipient and question. */
  private async notify(
    groupId: string,
    groupName: string,
    questionId: string,
    authorId: string,
    authorName: string,
    text: string,
    replyToUserId: string | null,
  ): Promise<void> {
    const recipients = await this.prisma.groupMember.findMany({
      where: {
        groupId,
        leftAt: null,
        notifyChat: true,
        userId: { not: authorId },
        OR: [{ user: { answers: { some: { groupQuestionId: questionId } } } }, ...(replyToUserId ? [{ userId: replyToUserId }] : [])],
      },
      select: { userId: true },
    });
    const userIds: string[] = [];
    for (const r of recipients) {
      if (await this.rateLimit.once(`chatpush:${questionId}:${r.userId}`, CHAT_PUSH_COOLDOWN_SEC)) userIds.push(r.userId);
    }
    await this.push.enqueue({
      kind: 'chatMessage',
      userIds,
      vars: { group: groupName, name: authorName, text: text.length > 80 ? `${text.slice(0, 79)}…` : text },
      data: { type: 'chat', groupId, questionId },
    });
  }
}

function summarize(rows: { emoji: string; userId: string }[], viewerId: string | null) {
  const map = new Map<string, { emoji: string; count: number; mine: boolean }>();
  for (const r of rows) {
    const e = map.get(r.emoji) ?? { emoji: r.emoji, count: 0, mine: false };
    e.count++;
    if (r.userId === viewerId) e.mine = true;
    map.set(r.emoji, e);
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}
