import { z } from 'zod';

/** Invite landing on the website (`/j/[code]`): never personal data — only the group name and size. */
export const PublicInvitePreview = z
  .object({
    name: z.string(),
    memberCount: z.number().int(),
    maxMembers: z.number().int(),
  })
  .meta({ id: 'PublicInvitePreview' });
export type PublicInvitePreview = z.infer<typeof PublicInvitePreview>;

export const PUBLIC_TICKET_CATEGORIES = ['CONTACT', 'BUG', 'FEEDBACK', 'PAYMENT', 'DELETE_ACCOUNT'] as const;

/** Website contact / account deletion form → support inbox (PLAN §11). */
export const PublicSupportRequest = z
  .object({
    category: z.enum(PUBLIC_TICKET_CATEGORIES),
    /** Where support replies (there is no app session on the web). */
    email: z.string().trim().toLowerCase().email().max(200),
    subject: z.string().trim().min(1).max(120).optional(),
    text: z.string().trim().min(1).max(4000),
    /** User ID copied from the app (Settings) — helps find the account; never trusted for access. */
    userId: z.string().trim().max(64).optional(),
    locale: z.string().max(16).optional(),
    /** Honeypot: humans leave it empty; bots that fill it get a fake success. */
    website: z.string().max(200).optional(),
  })
  .meta({ id: 'PublicSupportRequest' });
export type PublicSupportRequest = z.infer<typeof PublicSupportRequest>;

export const PublicSupportResult = z.object({ ok: z.literal(true) }).meta({ id: 'PublicSupportResult' });
export type PublicSupportResult = z.infer<typeof PublicSupportResult>;

/**
 * Guest join page on the website (`/q/[code]`, PLAN §3.12): just enough to say "you're joining X's game" — never the
 * group, its members or the players.
 */
export const PublicQuickGamePreview = z
  .object({
    gameId: z.uuid(),
    status: z.enum(['LOBBY', 'PLAYING', 'FINISHED', 'CANCELLED']),
    packName: z.string(),
    hostNickname: z.string(),
    playersCount: z.number().int(),
    /** A new guest can join right now. */
    joinable: z.boolean(),
    /** Why not: the game is over, guests are off (host or feature), or the guest limit is reached. */
    reason: z.enum(['ENDED', 'GUESTS_OFF', 'FULL']).optional(),
  })
  .meta({ id: 'PublicQuickGamePreview' });
export type PublicQuickGamePreview = z.infer<typeof PublicQuickGamePreview>;
