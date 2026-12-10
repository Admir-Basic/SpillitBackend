/**
 * Socket.IO event contract (PLAN.md §9.4). Source of truth lives here (src/realtime/socket-events.ts);
 * `pnpm contracts:build` copies it to contracts/socket-events.ts, and clients copy it with `pnpm api:generate`
 * (spillit-mobile, spillit-dashboard → src/api/generated/socket-events.ts).
 *
 * Keep this file dependency-free (plain TS types only).
 * Connect with `io(url, { auth: { token: <accessToken> } })`. Every socket is in `user:<userId>`;
 * `group:subscribe` adds it to `group:<groupId>` (members only).
 */

export type QuestionSlotKind = 'DAILY' | 'PACK' | 'CUSTOM';

/** State of one question button on the group screen (PLAN.md §3.6). */
export type QuestionSlotState = 'READY' | 'OPEN' | 'ANSWERED' | 'UPCOMING' | 'EXHAUSTED' | 'LOCKED';

export interface QuestionWaitingEvent {
  groupId: string;
  /** All slots that just received a new question (one push / one event per dispatch). */
  questions: Array<{ questionId: string; slotKey: string; kind: QuestionSlotKind; groupPackId?: string }>;
}

export interface QuestionRevealedEvent {
  groupId: string;
  questionId: string;
  slotKey: string;
  revealedById: string;
  revealedAt: string;
}

/** Aggregate only — never who voted for whom (results are fetched over REST after voting). */
export interface AnswerNewEvent {
  groupId: string;
  questionId: string;
  answersCount: number;
  memberCount: number;
}

/** Same shape as the REST `ChatMessage` (reactions are per-viewer there; here `mine` is always false). */
export interface ChatMessagePayload {
  id: string;
  questionId: string;
  author: { userId: string; nickname: string; avatarUrl: string | null } | null;
  text: string | null;
  gif: { url: string; provider: string; width: number | null; height: number | null } | null;
  replyTo: { id: string; authorNickname: string | null; text: string | null; hasGif: boolean } | null;
  reactions: Array<{ emoji: string; count: number; mine: boolean }>;
  deleted: boolean;
  createdAt: string;
}

export interface MessageNewEvent {
  groupId: string;
  questionId: string;
  message: ChatMessagePayload;
}

export interface MessageDeletedEvent {
  groupId: string;
  questionId: string;
  messageId: string;
}

export interface MessageReactionEvent {
  groupId: string;
  questionId: string;
  messageId: string;
  userId: string;
  emoji: string;
  removed: boolean;
  /** Totals after the change, so clients don't have to count. */
  reactions: Array<{ emoji: string; count: number }>;
}

export interface MemberJoinedEvent {
  groupId: string;
  userId: string;
  nickname: string;
  memberCount: number;
}

export interface MemberLeftEvent {
  groupId: string;
  userId: string;
  memberCount: number;
}

/** A pack was unlocked → a new slot appears, its first question is READY immediately. */
export interface PackUnlockedEvent {
  groupId: string;
  groupPackId: string;
  packSlug: string;
  boughtById: string;
  firstQuestionId: string | null;
}

export interface CoinsUpdatedEvent {
  balance: number;
  delta: number;
  reason: string;
}

/** Premium profile / group granted or revoked (IAP, promo, referral, refund). Profile → user room; group → group room. */
export interface PremiumUpdatedEvent {
  scope: 'PROFILE' | 'GROUP';
  groupId: string | null;
  isPremium: boolean;
}

export type QuickGameStatus = 'LOBBY' | 'PLAYING' | 'FINISHED' | 'CANCELLED';

/**
 * Quick game (PLAN §3.7) changed: created, player joined, started, answer, question closed (auto / admin reveal),
 * next question, ended, expired. Aggregates only — refetch `GET /groups/:id/quick/:gameId` for the full state.
 */
export interface QuickUpdatedEvent {
  groupId: string;
  gameId: string;
  status: QuickGameStatus;
  /** 0-based; -1 in the lobby. */
  currentIndex: number;
  currentQuestionId: string | null;
  /** Status of the current question (OPEN while voting, CLOSED once everyone voted or the admin revealed). */
  currentQuestionStatus: 'OPEN' | 'CLOSED' | null;
  answeredCount: number;
  playersCount: number;
}

export interface SupportReplyEvent {
  ticketId: string;
  messageId: string;
}

/**
 * Photo challenge (PLAN §3.13) changed: created, photo sent / replaced / removed, vote, closed. No details on purpose
 * (photos are hidden until you send yours) — refetch `GET /groups/:id/photo/:challengeId`.
 */
export interface PhotoUpdatedEvent {
  groupId: string;
  challengeId: string;
}

/** Weekly awards (PLAN §3.10) were just created for the group → refetch `GET /groups/:id/awards/:awardId`. */
export interface AwardsReadyEvent {
  groupId: string;
  awardId: string;
}

export interface ServerToClientEvents {
  'question:waiting': (e: QuestionWaitingEvent) => void;
  'question:revealed': (e: QuestionRevealedEvent) => void;
  'answer:new': (e: AnswerNewEvent) => void;
  'message:new': (e: MessageNewEvent) => void;
  'message:deleted': (e: MessageDeletedEvent) => void;
  'message:reaction': (e: MessageReactionEvent) => void;
  'member:joined': (e: MemberJoinedEvent) => void;
  'member:left': (e: MemberLeftEvent) => void;
  'pack:unlocked': (e: PackUnlockedEvent) => void;
  'coins:updated': (e: CoinsUpdatedEvent) => void;
  'premium:updated': (e: PremiumUpdatedEvent) => void;
  'support:reply': (e: SupportReplyEvent) => void;
  'photo:updated': (e: PhotoUpdatedEvent) => void;
  'quick:updated': (e: QuickUpdatedEvent) => void;
  'awards:ready': (e: AwardsReadyEvent) => void;
}

export interface ClientToServerEvents {
  'group:subscribe': (groupId: string, ack: (ok: boolean) => void) => void;
  'group:unsubscribe': (groupId: string) => void;
}

export const groupRoom = (groupId: string) => `group:${groupId}`;
export const userRoom = (userId: string) => `user:${userId}`;
