import { z } from 'zod';
import { MemberLite } from '../questions/questions.schemas.js';

export const ReactionSummary = z
  .object({ emoji: z.string(), count: z.number().int(), mine: z.boolean() })
  .meta({ id: 'ReactionSummary' });

export const ChatGif = z
  .object({ url: z.string(), provider: z.string(), width: z.number().int().nullable(), height: z.number().int().nullable() })
  .meta({ id: 'ChatGif' });

export const ChatMessage = z
  .object({
    id: z.uuid(),
    questionId: z.uuid(),
    /** null when the author's account was deleted. */
    author: MemberLite.nullable(),
    text: z.string().nullable(),
    gif: ChatGif.nullable(),
    replyTo: z
      .object({ id: z.uuid(), authorNickname: z.string().nullable(), text: z.string().nullable(), hasGif: z.boolean() })
      .nullable(),
    reactions: z.array(ReactionSummary),
    /** Deleted messages stay as a placeholder (text/gif removed). */
    deleted: z.boolean(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'ChatMessage' });
export type ChatMessage = z.infer<typeof ChatMessage>;

export const MessagePage = z
  .object({
    /** Oldest → newest. */
    items: z.array(ChatMessage),
    /** More older messages exist (pass `before` = id of the first item). */
    hasMore: z.boolean(),
  })
  .meta({ id: 'MessagePage' });
export type MessagePage = z.infer<typeof MessagePage>;

export const MessagesQuery = z.object({
  before: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type MessagesQuery = z.infer<typeof MessagesQuery>;

export const SendMessageRequest = z
  .object({
    text: z.string().trim().max(500).optional(),
    gif: z
      .object({
        url: z.url().max(500),
        provider: z.string().max(20),
        width: z.number().int().positive().max(4000).optional(),
        height: z.number().int().positive().max(4000).optional(),
      })
      .optional(),
    replyToId: z.uuid().optional(),
  })
  .meta({ id: 'SendMessageRequest' });
export type SendMessageRequest = z.infer<typeof SendMessageRequest>;

export const ReactRequest = z.object({ emoji: z.string().min(1).max(16) }).meta({ id: 'ReactRequest' });
export type ReactRequest = z.infer<typeof ReactRequest>;

export const ReactionResult = z
  .object({ messageId: z.uuid(), reactions: z.array(ReactionSummary) })
  .meta({ id: 'ReactionResult' });
export type ReactionResult = z.infer<typeof ReactionResult>;
