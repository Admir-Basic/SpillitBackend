import { z } from 'zod';
import { MemberLite } from '../questions/questions.schemas.js';

/** Photo challenge (PLAN §3.13). Dates are group-local calendar dates "YYYY-MM-DD". */
const LocalDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const PhotoChallengeStatus = z.enum(['OPEN', 'CLOSED']).meta({ id: 'PhotoChallengeStatus' });

export const PhotoMySubmission = z
  .object({ id: z.uuid(), imageUrl: z.string(), width: z.number().int(), height: z.number().int() })
  .meta({ id: 'PhotoMySubmission' });

export const PhotoSubmission = z
  .object({
    id: z.uuid(),
    member: MemberLite,
    imageUrl: z.string(),
    width: z.number().int(),
    height: z.number().int(),
    /** Votes for this photo; null until the viewer voted or the challenge is CLOSED. Never who voted. */
    votes: z.number().int().nullable(),
    isMine: z.boolean(),
    isWinner: z.boolean(),
  })
  .meta({ id: 'PhotoSubmission' });
export type PhotoSubmission = z.infer<typeof PhotoSubmission>;

export const PhotoWinner = z.object({ submissionId: z.uuid(), member: MemberLite }).meta({ id: 'PhotoWinner' });

export const PhotoChallenge = z
  .object({
    id: z.uuid(),
    groupId: z.uuid(),
    forDate: LocalDate,
    /** Localised: viewer's language, then the group's. */
    prompt: z.string(),
    status: PhotoChallengeStatus,
    closesAt: z.iso.datetime(),
    closedAt: z.iso.datetime().nullable(),
    /** Photos sent so far (visible to everyone, also before sending your own). */
    submissionsCount: z.number().int(),
    memberCount: z.number().int(),
    mySubmission: PhotoMySubmission.nullable(),
    /** The viewer sent a photo, or the challenge is CLOSED. */
    canSeePhotos: z.boolean(),
    /** Empty unless `canSeePhotos`. OPEN: oldest first; CLOSED: most votes first. Photos removed by moderation are left out. */
    submissions: z.array(PhotoSubmission),
    /** Submission id the viewer voted for. */
    myVote: z.uuid().nullable(),
    /** OPEN, the viewer sent a photo and there is somebody else's photo to vote for. */
    canVote: z.boolean(),
    /** Set once CLOSED with at least 2 photos and 1 vote. */
    winner: PhotoWinner.nullable(),
    /** Current members without a photo. */
    notSubmitted: z.array(MemberLite),
  })
  .meta({ id: 'PhotoChallenge' });
export type PhotoChallenge = z.infer<typeof PhotoChallenge>;

export const PhotoChallengeBrief = z
  .object({
    id: z.uuid(),
    forDate: LocalDate,
    prompt: z.string(),
    submissionsCount: z.number().int(),
    winner: z.object({ member: MemberLite, imageUrl: z.string() }).nullable(),
  })
  .meta({ id: 'PhotoChallengeBrief' });
export type PhotoChallengeBrief = z.infer<typeof PhotoChallengeBrief>;

export const PhotoOverview = z
  .object({
    /** The OPEN challenge, or the last closed one for a few days after it closed. */
    current: PhotoChallenge.nullable(),
    /** Last closed challenges, newest first. */
    recent: z.array(PhotoChallengeBrief),
  })
  .meta({ id: 'PhotoOverview' });
export type PhotoOverview = z.infer<typeof PhotoOverview>;

export const PhotoVoteRequest = z.object({ submissionId: z.uuid() }).meta({ id: 'PhotoVoteRequest' });
export type PhotoVoteRequest = z.infer<typeof PhotoVoteRequest>;
