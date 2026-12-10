import { Injectable } from '@nestjs/common';
import type { Group, PhotoChallenge as ChallengeRow, PhotoSubmission as SubmissionRow } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AppConfigService } from '../app-config/app-config.service.js';
import { StorageService } from '../storage/storage.service.js';
import { RateLimitService } from '../redis/rate-limit.service.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import { normalizeLocale, pickText } from '../common/i18n.js';
import { formatDate } from '../common/time.js';
import type { MemberLite } from '../questions/questions.schemas.js';
import { PHOTO_CURRENT_DAYS, PHOTO_RECENT_LIMIT, byVotes } from './photo.logic.js';
import { PhotoChallengeService } from './photo-challenge.service.js';
import type { PhotoChallenge, PhotoChallengeBrief, PhotoOverview } from './photo.schemas.js';

const UPLOADS_PER_HOUR = 20;
const VOTES_PER_MINUTE = 30;

interface ViewContext {
  userId: string;
  locales: string[];
  /** Everyone who was ever in the group (a former member keeps the nickname on photos they sent). */
  people: Map<string, MemberLite>;
  current: MemberLite[];
  memberCount: number;
}

/**
 * Photo challenge for the app (PLAN §3.13): one photo per member (replaceable while OPEN), other photos visible only
 * after sending your own or once CLOSED, one changeable vote for somebody else's photo, vote counts visible after
 * voting or once CLOSED. Who voted for whom is never returned.
 */
@Injectable()
export class PhotoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly storage: StorageService,
    private readonly rateLimit: RateLimitService,
    private readonly photos: PhotoChallengeService,
  ) {}

  /** 400 FEATURE_DISABLED when `features.photoChallenge` is switched off. */
  async assertEnabled(): Promise<void> {
    const { features } = await this.config.getPublicConfig();
    if (features.photoChallenge === false) throw badRequest('FEATURE_DISABLED', 'Photo challenges are off');
  }

  // ───────────── Read ─────────────

  async overview(group: Group, userId: string, now: Date = new Date()): Promise<PhotoOverview> {
    const [open, closed] = await Promise.all([
      this.prisma.photoChallenge.findFirst({ where: { groupId: group.id, status: 'OPEN' }, orderBy: { forDate: 'desc' } }),
      this.prisma.photoChallenge.findMany({
        where: { groupId: group.id, status: 'CLOSED' },
        orderBy: [{ forDate: 'desc' }],
        take: PHOTO_RECENT_LIMIT,
      }),
    ]);
    const ctx = await this.viewContext(group, userId);
    const freshFrom = now.getTime() - PHOTO_CURRENT_DAYS * 86_400_000;
    const lastClosed = closed[0] && closed[0].closedAt && closed[0].closedAt.getTime() >= freshFrom ? closed[0] : null;
    const current = open ?? lastClosed;

    const winnerIds = closed.map((c) => c.winnerSubmissionId).filter((id): id is string => !!id);
    const winners = winnerIds.length
      ? await this.prisma.photoSubmission.findMany({
          where: { id: { in: winnerIds }, removedAt: null },
          select: { id: true, userId: true, imageUrl: true },
        })
      : [];
    const winnerById = new Map(winners.map((w) => [w.id, w]));

    return {
      current: current ? await this.view(current, ctx, now) : null,
      recent: closed.map((c): PhotoChallengeBrief => {
        const w = c.winnerSubmissionId ? winnerById.get(c.winnerSubmissionId) : undefined;
        return {
          id: c.id,
          forDate: formatDate(c.forDate),
          prompt: pickText(c.prompt, ...ctx.locales),
          submissionsCount: c.submissionsCount,
          winner: w ? { member: person(ctx, w.userId), imageUrl: w.imageUrl } : null,
        };
      }),
    };
  }

  async detail(group: Group, challengeId: string, userId: string): Promise<PhotoChallenge> {
    return this.view(await this.load(group.id, challengeId), await this.viewContext(group, userId));
  }

  // ───────────── Write ─────────────

  /** First photo, or a replacement while OPEN (the old file and the votes it got are dropped). */
  async submit(group: Group, challengeId: string, userId: string, file: Buffer): Promise<PhotoChallenge> {
    // Checked before the upload so a late photo costs nothing; checked again under the lock.
    assertOpen(await this.load(group.id, challengeId));
    await this.rateLimit.hit(`photo:upload:${userId}`, UPLOADS_PER_HOUR, 3600);
    const image = await this.storage.uploadChallengePhoto(group.id, challengeId, file);

    let oldUrl: string | null = null;
    try {
      oldUrl = await this.prisma.$transaction(async (tx) => {
        const challenge = await this.photos.lock(tx, challengeId);
        if (!challenge || challenge.groupId !== group.id) throw notFound('Photo challenge not found');
        assertOpen(challenge);
        const existing = await tx.photoSubmission.findUnique({ where: { challengeId_userId: { challengeId, userId } } });
        if (existing) {
          await tx.photoVote.deleteMany({ where: { submissionId: existing.id } });
          await tx.photoSubmission.update({
            where: { id: existing.id },
            // A new photo counts from now (ties go to the earlier photo); a photo removed by moderation may be replaced.
            data: { imageUrl: image.url, width: image.width, height: image.height, createdAt: new Date(), removedAt: null },
          });
        } else {
          await tx.photoSubmission.create({
            data: { challengeId, userId, imageUrl: image.url, width: image.width, height: image.height },
          });
        }
        await this.photos.recount(tx, challengeId);
        // A removed photo's file is already gone.
        return existing && !existing.removedAt ? existing.imageUrl : null;
      });
    } catch (e) {
      await this.storage.deleteByUrl(image.url);
      throw e;
    }
    await this.storage.deleteByUrl(oldUrl);
    this.photos.emitUpdated(group.id, challengeId);
    return this.detail(group, challengeId, userId);
  }

  /** Take my photo back while OPEN: the votes it got and my own vote go with it. */
  async removeMine(group: Group, challengeId: string, userId: string): Promise<PhotoChallenge> {
    const url = await this.prisma.$transaction(async (tx) => {
      const challenge = await this.photos.lock(tx, challengeId);
      if (!challenge || challenge.groupId !== group.id) throw notFound('Photo challenge not found');
      assertOpen(challenge);
      const mine = await tx.photoSubmission.findUnique({ where: { challengeId_userId: { challengeId, userId } } });
      if (!mine || mine.removedAt) throw notFound('You have no photo in this challenge');
      await tx.photoVote.deleteMany({ where: { challengeId, OR: [{ submissionId: mine.id }, { userId }] } });
      await tx.photoSubmission.delete({ where: { id: mine.id } });
      await this.photos.recount(tx, challengeId);
      return mine.imageUrl;
    });
    await this.storage.deleteByUrl(url);
    this.photos.emitUpdated(group.id, challengeId);
    return this.detail(group, challengeId, userId);
  }

  /** One vote per member, for somebody else's photo, changeable while OPEN. Only members who sent a photo vote. */
  async vote(group: Group, challengeId: string, userId: string, submissionId: string): Promise<PhotoChallenge> {
    await this.rateLimit.hit(`photo:vote:${userId}`, VOTES_PER_MINUTE, 60);
    await this.prisma.$transaction(async (tx) => {
      const challenge = await this.photos.lock(tx, challengeId);
      if (!challenge || challenge.groupId !== group.id) throw notFound('Photo challenge not found');
      assertOpen(challenge);
      // One at a time: a transaction has a single connection.
      const mine = await tx.photoSubmission.findUnique({ where: { challengeId_userId: { challengeId, userId } } });
      const target = await tx.photoSubmission.findFirst({ where: { id: submissionId, challengeId, removedAt: null } });
      if (!mine || mine.removedAt) throw badRequest('PHOTO_SUBMIT_FIRST', 'Send your photo before voting');
      if (!target) throw notFound('Photo not found');
      if (target.userId === userId) throw badRequest('PHOTO_OWN_VOTE', 'You cannot vote for your own photo');
      await tx.photoVote.upsert({
        where: { challengeId_userId: { challengeId, userId } },
        create: { challengeId, userId, submissionId },
        update: { submissionId },
      });
      await this.photos.recount(tx, challengeId);
    });
    this.photos.emitUpdated(group.id, challengeId);
    return this.detail(group, challengeId, userId);
  }

  // ───────────── View ─────────────

  private async load(groupId: string, challengeId: string): Promise<ChallengeRow> {
    const challenge = await this.prisma.photoChallenge.findFirst({ where: { id: challengeId, groupId } });
    if (!challenge) throw notFound('Photo challenge not found');
    return challenge;
  }

  private async viewContext(group: Group, userId: string): Promise<ViewContext> {
    const [user, members] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: userId }, select: { locale: true } }),
      this.prisma.groupMember.findMany({
        where: { groupId: group.id },
        select: { userId: true, nickname: true, leftAt: true, user: { select: { avatarUrl: true } } },
        orderBy: { joinedAt: 'asc' },
      }),
    ]);
    const lite = (m: (typeof members)[number]): MemberLite => ({ userId: m.userId, nickname: m.nickname, avatarUrl: m.user.avatarUrl });
    const current = members.filter((m) => !m.leftAt).map(lite);
    return {
      userId,
      locales: [normalizeLocale(user?.locale), group.locale],
      people: new Map(members.map((m) => [m.userId, lite(m)])),
      current,
      memberCount: current.length,
    };
  }

  private async view(c: ChallengeRow, ctx: ViewContext, now: Date = new Date()): Promise<PhotoChallenge> {
    const [rows, vote] = await Promise.all([
      this.prisma.photoSubmission.findMany({ where: { challengeId: c.id, removedAt: null }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
      this.prisma.photoVote.findUnique({
        where: { challengeId_userId: { challengeId: c.id, userId: ctx.userId } },
        select: { submissionId: true },
      }),
    ]);
    const closed = c.status === 'CLOSED';
    const mine = rows.find((s) => s.userId === ctx.userId) ?? null;
    const myVote = vote && rows.some((s) => s.id === vote.submissionId) ? vote.submissionId : null;
    const canSeePhotos = closed || !!mine;
    const showVotes = closed || !!myVote;
    const winner = closed && c.winnerSubmissionId ? (rows.find((s) => s.id === c.winnerSubmissionId) ?? null) : null;
    const submitted = new Set(rows.map((s) => s.userId));
    const ordered: SubmissionRow[] = closed
      ? [...rows].sort((a, b) => byVotes({ ...a, votes: a.votesCount }, { ...b, votes: b.votesCount }))
      : rows;

    return {
      id: c.id,
      groupId: c.groupId,
      forDate: formatDate(c.forDate),
      prompt: pickText(c.prompt, ...ctx.locales),
      status: c.status,
      closesAt: c.closesAt.toISOString(),
      closedAt: c.closedAt?.toISOString() ?? null,
      submissionsCount: rows.length,
      memberCount: ctx.memberCount,
      mySubmission: mine ? { id: mine.id, imageUrl: mine.imageUrl, width: mine.width, height: mine.height } : null,
      canSeePhotos,
      submissions: canSeePhotos
        ? ordered.map((s) => ({
            id: s.id,
            member: person(ctx, s.userId),
            imageUrl: s.imageUrl,
            width: s.width,
            height: s.height,
            votes: showVotes ? s.votesCount : null,
            isMine: s.userId === ctx.userId,
            isWinner: winner?.id === s.id,
          }))
        : [],
      myVote,
      canVote: !closed && c.closesAt > now && !!mine && rows.some((s) => s.userId !== ctx.userId),
      winner: winner ? { submissionId: winner.id, member: person(ctx, winner.userId) } : null,
      notSubmitted: ctx.current.filter((m) => !submitted.has(m.userId)),
    };
  }
}

/** The worker closes challenges once a minute; a write that arrives after closesAt is already too late. */
function assertOpen(challenge: { status: 'OPEN' | 'CLOSED'; closesAt: Date }, now: Date = new Date()): void {
  if (challenge.status !== 'OPEN' || challenge.closesAt <= now) {
    throw conflict('PHOTO_CLOSED', 'The photo challenge is closed');
  }
}

function person(ctx: ViewContext, userId: string): MemberLite {
  return ctx.people.get(userId) ?? { userId, nickname: '?', avatarUrl: null };
}
