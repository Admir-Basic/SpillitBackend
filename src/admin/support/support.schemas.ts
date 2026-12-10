import { z } from 'zod';
import { PlatformSchema } from '../../me/me.schemas.js';

export const TICKET_CATEGORIES = [
  'BUG',
  'FEEDBACK',
  'CONTACT',
  'PACK_PROBLEM',
  'REPORT_USER',
  'REPORT_QUESTION',
  'PAYMENT',
  'DELETE_ACCOUNT',
] as const;
export const TICKET_STATUSES = ['OPEN', 'PENDING_USER', 'RESOLVED', 'CLOSED'] as const;
export const TICKET_PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
export const AUTHOR_TYPES = ['USER', 'ADMIN', 'SYSTEM'] as const;

// ───────────────────────────── App side (/v1/support) ─────────────────────────────

export const SupportTicketCategory = z.enum(TICKET_CATEGORIES).meta({ id: 'SupportTicketCategory' });
export const SupportTicketStatus = z.enum(TICKET_STATUSES).meta({ id: 'SupportTicketStatus' });

const DEVICE_INFO_MAX_CHARS = 2000;

/** Free-form device details sent by the app (os, osVersion, model, …); flat, small. */
export const SupportDeviceInfo = z
  .record(z.string().max(40), z.union([z.string().max(200), z.number(), z.boolean(), z.null()]))
  .refine((v) => Object.keys(v).length <= 20, { message: 'At most 20 keys' })
  .refine((v) => JSON.stringify(v).length <= DEVICE_INFO_MAX_CHARS, { message: 'deviceInfo too large' })
  .meta({ id: 'SupportDeviceInfo' });

export const SupportCreateTicketRequest = z
  .object({
    category: SupportTicketCategory,
    subject: z.string().trim().min(1).max(120),
    /** First message of the conversation. */
    text: z.string().trim().min(1).max(4000),
    /** Group the problem is about (must be a member). */
    groupId: z.uuid().optional(),
    /** What the ticket refers to, e.g. refType "pack" + refId <packId>, "user" / "question" / "purchase". */
    refType: z.string().trim().min(1).max(40).optional(),
    refId: z.string().trim().min(1).max(64).optional(),
    contactEmail: z.string().trim().toLowerCase().email().max(200).optional(),
    deviceInfo: SupportDeviceInfo.optional(),
  })
  .meta({ id: 'SupportCreateTicketRequest' });
export type SupportCreateTicketRequest = z.infer<typeof SupportCreateTicketRequest>;

export const SupportReplyRequest = z
  .object({ text: z.string().trim().min(1).max(4000) })
  .meta({ id: 'SupportReplyRequest' });
export type SupportReplyRequest = z.infer<typeof SupportReplyRequest>;

export const SupportMessage = z
  .object({
    id: z.uuid(),
    /** USER = the app user, ADMIN = Spillit support, SYSTEM = automatic note. */
    authorType: z.enum(AUTHOR_TYPES),
    text: z.string(),
    createdAt: z.iso.datetime(),
    /** For support messages: when the user read it. */
    readAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'SupportMessage' });
export type SupportMessage = z.infer<typeof SupportMessage>;

export const SupportTicket = z
  .object({
    id: z.uuid(),
    category: SupportTicketCategory,
    subject: z.string(),
    status: SupportTicketStatus,
    createdAt: z.iso.datetime(),
    lastMessageAt: z.iso.datetime(),
    /** Support messages the user hasn't read yet (badge). */
    unreadCount: z.number().int(),
    lastMessage: SupportMessage.nullable(),
  })
  .meta({ id: 'SupportTicket' });
export type SupportTicket = z.infer<typeof SupportTicket>;

export const SupportTicketList = z
  .object({ items: z.array(SupportTicket), unreadTotal: z.number().int() })
  .meta({ id: 'SupportTicketList' });
export type SupportTicketList = z.infer<typeof SupportTicketList>;

export const SupportTicketDetail = z
  .object({
    ticket: SupportTicket,
    groupId: z.uuid().nullable(),
    refType: z.string().nullable(),
    refId: z.string().nullable(),
    /** Oldest first; never contains internal notes. */
    messages: z.array(SupportMessage),
  })
  .meta({ id: 'SupportTicketDetail' });
export type SupportTicketDetail = z.infer<typeof SupportTicketDetail>;

// ───────────────────────────── Admin side (/v1/admin/support) ─────────────────────────────

export const AdminTicketCategory = z.enum(TICKET_CATEGORIES).meta({ id: 'AdminTicketCategory' });
export const AdminTicketStatus = z.enum(TICKET_STATUSES).meta({ id: 'AdminTicketStatus' });
export const AdminTicketPriority = z.enum(TICKET_PRIORITIES).meta({ id: 'AdminTicketPriority' });

const BoolQuery = z.enum(['true', 'false']).transform((v) => v === 'true');

export const TicketInboxQuery = z.object({
  status: AdminTicketStatus.optional(),
  category: AdminTicketCategory.optional(),
  platform: PlatformSchema.optional(),
  priority: AdminTicketPriority.optional(),
  assignedAdminId: z.uuid().optional(),
  /** true = only tickets nobody is assigned to. */
  unassigned: BoolQuery.optional(),
  /** Subject / contact email / user display name contains, or exact ticket id / user id. */
  q: z.string().trim().min(1).max(100).optional(),
  sort: z.enum(['lastMessageAt_desc', 'lastMessageAt_asc', 'createdAt_desc', 'createdAt_asc']).default('lastMessageAt_desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type TicketInboxQuery = z.infer<typeof TicketInboxQuery>;

export const AdminSupportMessage = z
  .object({
    id: z.uuid(),
    authorType: z.enum(AUTHOR_TYPES),
    /** userId for USER, adminId for ADMIN. */
    authorId: z.uuid().nullable(),
    /** Admin email for ADMIN messages. */
    authorEmail: z.string().nullable(),
    text: z.string(),
    /** Internal note — never shown to the user. */
    internal: z.boolean(),
    createdAt: z.iso.datetime(),
    /** USER message: when an admin opened/answered the ticket; ADMIN message: when the user read it. */
    readAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'AdminSupportMessage' });
export type AdminSupportMessage = z.infer<typeof AdminSupportMessage>;

export const AdminSupportTicket = z
  .object({
    id: z.uuid(),
    category: AdminTicketCategory,
    subject: z.string(),
    status: AdminTicketStatus,
    priority: AdminTicketPriority,
    userId: z.uuid().nullable(),
    userDisplayName: z.string().nullable(),
    contactEmail: z.string().nullable(),
    platform: PlatformSchema.nullable(),
    appVersion: z.string().nullable(),
    assignedAdminId: z.uuid().nullable(),
    assignedAdminEmail: z.string().nullable(),
    createdAt: z.iso.datetime(),
    lastMessageAt: z.iso.datetime(),
    /** USER messages not yet seen by support (seen = an admin opened the ticket or replied after them). */
    unreadCount: z.number().int(),
    lastMessage: AdminSupportMessage.nullable(),
  })
  .meta({ id: 'AdminSupportTicket' });
export type AdminSupportTicket = z.infer<typeof AdminSupportTicket>;

export const AdminSupportTicketPage = z
  .object({
    items: z.array(AdminSupportTicket),
    page: z.number().int(),
    pageSize: z.number().int(),
    total: z.number().int(),
    /** Tickets per status (all tickets, ignoring filters) for the inbox tabs. */
    statusCounts: z.object({
      OPEN: z.number().int(),
      PENDING_USER: z.number().int(),
      RESOLVED: z.number().int(),
      CLOSED: z.number().int(),
    }),
  })
  .meta({ id: 'AdminSupportTicketPage' });
export type AdminSupportTicketPage = z.infer<typeof AdminSupportTicketPage>;

export const AdminSupportUserPanel = z
  .object({
    id: z.uuid(),
    displayName: z.string().nullable(),
    avatarUrl: z.string().nullable(),
    locale: z.string(),
    createdAt: z.iso.datetime(),
    lastSeenAt: z.iso.datetime().nullable(),
    bannedAt: z.iso.datetime().nullable(),
    deletedAt: z.iso.datetime().nullable(),
    isPremium: z.boolean(),
    coinBalance: z.number().int(),
    devices: z.array(
      z.object({ platform: PlatformSchema, appVersion: z.string().nullable(), lastSeenAt: z.iso.datetime() }),
    ),
    groups: z.array(
      z.object({
        id: z.uuid(),
        name: z.string(),
        nickname: z.string(),
        isAdmin: z.boolean(),
        memberCount: z.number().int(),
        isPremium: z.boolean(),
      }),
    ),
    /** null for roles without finance access. */
    purchases: z.object({ count: z.number().int(), totalUsd: z.number(), refunded: z.number().int() }).nullable(),
    recentTickets: z.array(
      z.object({
        id: z.uuid(),
        subject: z.string(),
        category: AdminTicketCategory,
        status: AdminTicketStatus,
        createdAt: z.iso.datetime(),
      }),
    ),
  })
  .meta({ id: 'AdminSupportUserPanel' });
export type AdminSupportUserPanel = z.infer<typeof AdminSupportUserPanel>;

export const AdminSupportTicketDetail = z
  .object({
    ticket: AdminSupportTicket,
    deviceInfo: z.record(z.string(), z.unknown()).nullable(),
    group: z.object({ id: z.uuid(), name: z.string() }).nullable(),
    refType: z.string().nullable(),
    refId: z.string().nullable(),
    /** Oldest first, including internal notes. */
    messages: z.array(AdminSupportMessage),
    /** null for web tickets without an account. */
    user: AdminSupportUserPanel.nullable(),
  })
  .meta({ id: 'AdminSupportTicketDetail' });
export type AdminSupportTicketDetail = z.infer<typeof AdminSupportTicketDetail>;

export const AdminSupportReplyRequest = z
  .object({
    text: z.string().trim().min(1).max(4000),
    /** Internal note: visible only in the dashboard, no push, status unchanged. */
    internal: z.boolean().default(false),
  })
  .meta({ id: 'AdminSupportReplyRequest' });
export type AdminSupportReplyRequest = z.infer<typeof AdminSupportReplyRequest>;

export const AdminUpdateTicketRequest = z
  .object({
    status: AdminTicketStatus.optional(),
    priority: AdminTicketPriority.optional(),
    /** null = unassign. */
    assignedAdminId: z.uuid().nullable().optional(),
  })
  .meta({ id: 'AdminUpdateTicketRequest' });
export type AdminUpdateTicketRequest = z.infer<typeof AdminUpdateTicketRequest>;

export const AdminSavedReply = z
  .object({ id: z.uuid(), title: z.string(), body: z.string(), createdAt: z.iso.datetime(), updatedAt: z.iso.datetime() })
  .meta({ id: 'AdminSavedReply' });
export type AdminSavedReply = z.infer<typeof AdminSavedReply>;

export const AdminSavedReplyList = z.object({ items: z.array(AdminSavedReply) }).meta({ id: 'AdminSavedReplyList' });
export type AdminSavedReplyList = z.infer<typeof AdminSavedReplyList>;

export const AdminSavedReplyRequest = z
  .object({ title: z.string().trim().min(1).max(80), body: z.string().trim().min(1).max(4000) })
  .meta({ id: 'AdminSavedReplyRequest' });
export type AdminSavedReplyRequest = z.infer<typeof AdminSavedReplyRequest>;

export const AdminUpdateSavedReplyRequest = AdminSavedReplyRequest.partial().meta({ id: 'AdminUpdateSavedReplyRequest' });
export type AdminUpdateSavedReplyRequest = z.infer<typeof AdminUpdateSavedReplyRequest>;
