import { z } from 'zod';
import { DAILY_TIME_REGEX } from '../common/time.js';
import { TimeZoneSchema } from '../me/me.schemas.js';
import { MemberLite } from '../questions/questions.schemas.js';
import { QuestionToneSchema } from '../questions/tone.js';
import { RecapBrief } from '../recaps/recaps.schemas.js';
import { WeeklyAwardsBrief } from '../awards/awards.schemas.js';

export const MemberRoleSchema = z.enum(['ADMIN', 'MEMBER']).meta({ id: 'MemberRole' });
const GroupName = z.string().trim().min(1).max(30);
const Nickname = z.string().trim().min(1).max(24);
const DailyTime = z.string().regex(DAILY_TIME_REGEX, 'Expected HH:mm');

export const GroupMemberInfo = MemberLite.extend({
  role: MemberRoleSchema,
  joinedAt: z.iso.datetime(),
  streak: z.number().int(),
}).meta({ id: 'GroupMemberInfo' });
export type GroupMemberInfo = z.infer<typeof GroupMemberInfo>;

export const GroupSummary = z
  .object({
    id: z.uuid(),
    name: z.string(),
    memberCount: z.number().int(),
    isActive: z.boolean(),
    /** Up to 4 members for the overlapping avatars on the Home card. */
    membersPreview: z.array(MemberLite),
    myRole: MemberRoleSchema,
    /** Slots waiting to be revealed or for my vote — the "🔔 3 new questions" badge (PLAN §4.2). */
    pendingCount: z.number().int(),
    /** Open questions I already voted on. */
    answeredCount: z.number().int(),
    lastActivityAt: z.iso.datetime(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'GroupSummary' });
export type GroupSummary = z.infer<typeof GroupSummary>;

export const GroupList = z.object({ items: z.array(GroupSummary) }).meta({ id: 'GroupList' });
export type GroupList = z.infer<typeof GroupList>;

export const MyMembership = z
  .object({
    role: MemberRoleSchema,
    nickname: z.string(),
    joinedAt: z.iso.datetime(),
    streak: z.number().int(),
    /** Streak lost at the last close that can still be bought back ("Spasi streak"); null = nothing to save. */
    lostStreak: z.number().int().nullable().optional(),
    streakSaveUntil: z.iso.datetime().nullable().optional(),
    /** Premium profile: this month's save is free. */
    streakSaveFree: z.boolean().optional(),
    notifyDaily: z.boolean(),
    notifyChat: z.boolean(),
    notifyReminders: z.boolean(),
  })
  .meta({ id: 'MyMembership' });

/** EVERY_DAY, or WEEKDAYS = new questions only Mon–Fri in the group's timezone (coworkers). */
export const QuestionDaysSchema = z.enum(['EVERY_DAY', 'WEEKDAYS']).meta({ id: 'QuestionDays' });

export const GroupDetail = z
  .object({
    id: z.uuid(),
    name: z.string(),
    shortId: z.string(),
    inviteCode: z.string(),
    inviteUrl: z.string(),
    dailyTime: z.string(),
    timezone: z.string(),
    /** When the admin may change dailyTime again (null = now). */
    dailyTimeChangeableAt: z.iso.datetime().nullable(),
    questionDays: QuestionDaysSchema,
    /** Group tone (PLAN §5.4): which daily-pool questions the group gets — MILD only / MILD + NORMAL / all, SPICY 2× more often. */
    tone: QuestionToneSchema.optional(),
    allowAdult: z.boolean(),
    requireApproval: z.boolean(),
    /** Premium group (PLAN §7.3): bonus question every day, no ads for anyone in the group. */
    isPremium: z.boolean().optional(),
    locale: z.string(),
    memberCount: z.number().int(),
    maxMembers: z.number().int(),
    minActiveMembers: z.number().int(),
    isActive: z.boolean(),
    adminId: z.uuid(),
    createdAt: z.iso.datetime(),
    members: z.array(GroupMemberInfo),
    me: MyMembership,
    /** Pending join requests (admin only, otherwise 0). */
    pendingRequestsCount: z.number().int(),
    /** Newest monthly recap (PLAN §3.4) for the "your recap is ready" card; null = none yet. */
    latestRecap: RecapBrief.nullable().optional(),
    /** Newest weekly awards (PLAN §3.10) for the "awards are in" card; null = none yet. `weekEnd` is exclusive. */
    latestAwards: WeeklyAwardsBrief.nullable().optional(),
  })
  .meta({ id: 'GroupDetail' });
export type GroupDetail = z.infer<typeof GroupDetail>;

export const CreateGroupRequest = z
  .object({
    name: GroupName,
    nickname: Nickname,
    dailyTime: DailyTime,
    timezone: TimeZoneSchema,
    /** Defaults to EVERY_DAY. */
    questionDays: QuestionDaysSchema.optional(),
    /** Defaults to NORMAL. */
    tone: QuestionToneSchema.optional(),
  })
  .meta({ id: 'CreateGroupRequest' });
export type CreateGroupRequest = z.infer<typeof CreateGroupRequest>;

export const UpdateGroupRequest = z
  .object({
    name: GroupName.optional(),
    /** Can change once per `limits.dailyTimeChangeCooldownDays`. */
    dailyTime: DailyTime.optional(),
    timezone: TimeZoneSchema.optional(),
    /** Any time (no cooldown); open questions get their closing time recomputed. */
    questionDays: QuestionDaysSchema.optional(),
    /** Any time (no cooldown); applies from the next question of the day. */
    tone: QuestionToneSchema.optional(),
    requireApproval: z.boolean().optional(),
    /** Only when every member confirmed 18+. */
    allowAdult: z.boolean().optional(),
  })
  .meta({ id: 'UpdateGroupRequest' });
export type UpdateGroupRequest = z.infer<typeof UpdateGroupRequest>;

export const InvitePreview = z
  .object({
    name: z.string(),
    memberCount: z.number().int(),
    maxMembers: z.number().int(),
    members: z.array(MemberLite),
    requireApproval: z.boolean(),
    /** Set when I'm already a member (the app opens the group directly). */
    groupId: z.uuid().nullable(),
  })
  .meta({ id: 'InvitePreview' });
export type InvitePreview = z.infer<typeof InvitePreview>;

export const JoinGroupRequest = z
  .object({
    inviteCode: z.string().trim().min(4).max(32),
    nickname: Nickname,
    /** Referral code from the invite link (`?r=`) — the member who shared it (PLAN §7.1). */
    referralCode: z.string().trim().max(16).optional(),
  })
  .meta({ id: 'JoinGroupRequest' });
export type JoinGroupRequest = z.infer<typeof JoinGroupRequest>;

export const CreateJoinRequestRequest = z
  .object({ shortId: z.string().trim().min(4).max(12), nickname: Nickname, referralCode: z.string().trim().max(16).optional() })
  .meta({ id: 'CreateJoinRequestRequest' });
export type CreateJoinRequestRequest = z.infer<typeof CreateJoinRequestRequest>;

export const JoinResult = z
  .object({
    status: z.enum(['JOINED', 'REQUESTED']),
    /** Null for a request by group ID (the group stays hidden until the admin accepts). */
    groupId: z.uuid().nullable(),
  })
  .meta({ id: 'JoinResult' });
export type JoinResult = z.infer<typeof JoinResult>;

export const JoinRequestItem = MemberLite.extend({ id: z.uuid(), createdAt: z.iso.datetime() }).meta({
  id: 'JoinRequestItem',
});
export const JoinRequestList = z.object({ items: z.array(JoinRequestItem) }).meta({ id: 'JoinRequestList' });
export type JoinRequestList = z.infer<typeof JoinRequestList>;

export const UpdateMyMembershipRequest = z
  .object({
    nickname: Nickname.optional(),
    notifyDaily: z.boolean().optional(),
    notifyChat: z.boolean().optional(),
    notifyReminders: z.boolean().optional(),
  })
  .meta({ id: 'UpdateMyMembershipRequest' });
export type UpdateMyMembershipRequest = z.infer<typeof UpdateMyMembershipRequest>;

export const TransferAdminRequest = z.object({ userId: z.uuid() }).meta({ id: 'TransferAdminRequest' });
export type TransferAdminRequest = z.infer<typeof TransferAdminRequest>;
