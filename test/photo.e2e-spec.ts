import type { INestApplication } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import sharp from 'sharp';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { RedisModule } from '../src/redis/redis.module.js';
import { RealtimeModule } from '../src/realtime/realtime.module.js';
import { PushModule } from '../src/push/push.module.js';
import { renderPush } from '../src/push/push.messages.js';
import { redisConnection } from '../src/worker/queues.js';
import { hashPassword } from '../src/admin/core/password.js';
import { buildOpenApiDocument } from '../src/openapi.js';
import { addDays, formatDate, localDate, zonedToUtc } from '../src/common/time.js';
import { DispatchService } from '../src/questions/dispatch.service.js';
import { StorageService } from '../src/storage/storage.service.js';
import { isoWeekday } from '../src/photo/photo.logic.js';
import { PhotoChallengeService } from '../src/photo/photo-challenge.service.js';
import { PhotoCloseService } from '../src/photo/photo-close.service.js';
import { PhotoWorkerModule } from '../src/photo/photo-worker.module.js';
import { api, createTestApp, signUp, type TestUser } from './helpers.js';

const TZ = 'Europe/Sarajevo';
/** Uploads need object storage (MinIO locally). Without it photos are inserted directly and the file checks are skipped. */
const HAS_STORAGE = !!(process.env.S3_ENDPOINT && process.env.S3_ACCESS_KEY && process.env.S3_SECRET_KEY && process.env.S3_PUBLIC_URL);

interface Sub {
  id: string;
  member: { userId: string; nickname: string };
  imageUrl: string;
  votes: number | null;
  isMine: boolean;
  isWinner: boolean;
}

/** Photo challenge (PLAN §3.13): creation with the dispatch, photos, visibility, votes, close + coins, moderation, cleanup. */
describe('Photo challenge (e2e)', () => {
  let app: INestApplication<App>;
  let workerLike: TestingModule;
  let prisma: PrismaService;
  let storage: StorageService;
  let photos: PhotoChallengeService;
  let closer: PhotoCloseService;
  const tag = randomUUID().slice(0, 6);
  const owner = { email: `ph-owner-${tag}@test.local`, password: 'owner-password-1' };
  const promptKeys = [`test-${tag}-desk`, `test-${tag}-view`];
  let ownerToken: string;
  let ana: TestUser;
  let sara: TestUser;
  let mirza: TestUser;
  let dino: TestUser;
  let outsider: TestUser;
  let groupId: string;
  let challengeId: string;
  let saturday: Date;
  const uploaded: string[] = [];

  const http = () => request(app.getHttpServer());
  const admin = () => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${ownerToken}`),
    post: (url: string, body?: object) => http().post(url).set('Authorization', `Bearer ${ownerToken}`).send(body ?? {}),
  });
  const base = () => `/v1/groups/${groupId}/photo`;

  const jpeg = (width = 800, height = 600) =>
    sharp({ create: { width, height, channels: 3, background: { r: 200, g: 80, b: 40 } } })
      .jpeg()
      .withExif({ IFD0: { Copyright: 'secret owner', Make: 'TestCam' } })
      .toBuffer();

  const upload = (user: TestUser, file: Buffer, id = challengeId, contentType = 'image/jpeg') =>
    http()
      .post(`${base()}/${id}/submission`)
      .set('Authorization', `Bearer ${user.accessToken}`)
      .attach('file', file, { filename: 'photo.jpg', contentType });

  /** Sends a photo: through the API with storage, straight into the DB without it. Returns the PhotoChallenge. */
  const put = async (user: TestUser, id = challengeId) => {
    if (HAS_STORAGE) {
      const res = await upload(user, await jpeg(), id).expect(200);
      uploaded.push(res.body.mySubmission.imageUrl);
      return res.body;
    }
    await prisma.$transaction(async (tx) => {
      await photos.lock(tx, id);
      await tx.photoSubmission.create({
        data: { challengeId: id, userId: user.userId, imageUrl: `https://photos.invalid/${randomUUID()}.webp`, width: 800, height: 600 },
      });
      await photos.recount(tx, id);
    });
    return (await api(app, user).get(`${base()}/${id}`).expect(200)).body;
  };
  const view = async (user: TestUser, id = challengeId) => (await api(app, user).get(`${base()}/${id}`).expect(200)).body;
  const vote = (user: TestUser, submissionId: string, id = challengeId) =>
    api(app, user).post(`${base()}/${id}/vote`, { submissionId });
  const subOf = (body: { submissions: Sub[] }, user: TestUser) => body.submissions.find((s) => s.member.userId === user.userId);
  const votesOf = (body: { submissions: Sub[] }) =>
    Object.fromEntries(body.submissions.map((s) => [s.member.nickname, s.votes]));

  /** The stored object, fetched from MinIO itself (S3_PUBLIC_URL may be a LAN address). */
  const fetchStored = (url: string) => {
    const publicBase = process.env.S3_PUBLIC_URL!.replace(/\/$/, '');
    return fetch(url.replace(publicBase, `${process.env.S3_ENDPOINT!.replace(/\/$/, '')}/${process.env.S3_BUCKET ?? 'spillit'}`));
  };
  const expectStored = async (url: string, stored: boolean) => {
    if (!HAS_STORAGE) return;
    const res = await fetchStored(url);
    if (stored) expect(res.status).toBe(200);
    else expect([403, 404]).toContain(res.status);
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    storage = app.get(StorageService);
    photos = app.get(PhotoChallengeService);
    // The worker's wiring for closing (winner + coins), without its processors and job schedulers.
    workerLike = await Test.createTestingModule({
      imports: [PrismaModule, BullModule.forRoot({ connection: redisConnection() }), RedisModule, RealtimeModule, PushModule, PhotoWorkerModule],
    }).compile();
    await workerLike.init();
    closer = workerLike.get(PhotoCloseService);

    await prisma.adminUser.create({ data: { email: owner.email, role: 'OWNER', passwordHash: await hashPassword(owner.password) } });
    ownerToken = (await http().post('/v1/admin/auth/login').send(owner).expect(200)).body.accessToken;
    await prisma.photoPrompt.createMany({
      data: [
        { key: promptKeys[0]!, text: { en: 'Your desk right now', bs: 'Tvoj sto upravo sada' } },
        { key: promptKeys[1]!, text: { en: 'The view from your window', bs: 'Pogled s tvog prozora' } },
      ],
    });

    [ana, sara, mirza, dino, outsider] = await Promise.all([signUp(app, 'en'), signUp(app), signUp(app), signUp(app), signUp(app)]);
    const g = await api(app, ana)
      .post('/v1/groups', { name: `Photo ${tag}`, nickname: 'Ana', dailyTime: '09:00', timezone: TZ })
      .expect(201);
    groupId = g.body.id;
    await api(app, sara).post('/v1/groups/join', { inviteCode: g.body.inviteCode, nickname: 'Sara' }).expect(200);
    await api(app, mirza).post('/v1/groups/join', { inviteCode: g.body.inviteCode, nickname: 'Mirza' }).expect(200);
    await api(app, dino).post('/v1/groups/join', { inviteCode: g.body.inviteCode, nickname: 'Dino' }).expect(200);

    // The first Saturday after today (group-local): the default limits.photoChallengeWeekday.
    saturday = addDays(localDate(TZ), 1);
    while (isoWeekday(saturday) !== 6) saturday = addDays(saturday, 1);
  });

  afterAll(async () => {
    const left = groupId ? await prisma.photoSubmission.findMany({ where: { challenge: { groupId } }, select: { imageUrl: true } }) : [];
    for (const url of new Set([...uploaded, ...left.map((s) => s.imageUrl)])) await storage.deleteByUrl(url);
    if (groupId) await prisma.group.delete({ where: { id: groupId } });
    await prisma.user.deleteMany({
      where: { id: { in: [ana, sara, mirza, dino, outsider].filter(Boolean).map((u) => u.userId) } },
    });
    await prisma.photoPrompt.deleteMany({ where: { key: { in: promptKeys } } });
    const admins = await prisma.adminUser.findMany({ where: { email: owner.email } });
    await prisma.auditLog.deleteMany({ where: { adminId: { in: admins.map((a) => a.id) } } });
    await prisma.adminUser.deleteMany({ where: { id: { in: admins.map((a) => a.id) } } });
    await workerLike?.close();
    await app.close();
  });

  it('OpenAPI has the photo operations', () => {
    const doc = buildOpenApiDocument(app);
    const ids = Object.values(doc.paths).flatMap((p) => Object.values(p as Record<string, { operationId?: string }>).map((o) => o.operationId));
    expect(ids).toEqual(expect.arrayContaining(['getPhotoOverview', 'getPhotoChallenge', 'submitPhoto', 'deleteMyPhoto', 'votePhoto']));
  });

  it('the push text carries the prompt in the recipient language', () => {
    const vars = { group: 'Raja', text: 'Your desk', textByLocale: { en: 'Your desk', bs: 'Tvoj sto' } };
    expect(renderPush('photoChallenge', 'bs', vars).body).toBe('📸 Foto izazov u grupi Raja: Tvoj sto');
    expect(renderPush('photoChallenge', 'en', vars).body).toBe('📸 Photo challenge in Raja: Your desk');
    expect(renderPush('photoChallenge', 'bs', { group: 'Raja', text: 'Your desk' }).body).toContain('Your desk');
    expect(renderPush('photoWinner', 'en', { group: 'Raja', name: 'Mirza' }).body).toBe('🏆 Mirza won the photo challenge in Raja');
  });

  it('arrives with the dispatch on the photo weekday, once', async () => {
    // Friday is not the day for an EVERY_DAY group.
    expect(await photos.createIfDue(groupId, addDays(saturday, -1))).toBeNull();

    const created = await app.get(DispatchService).dispatchGroup(groupId, zonedToUtc(saturday, '12:00', TZ));
    expect(created).toBeGreaterThan(0);
    // Run on a Saturday, the group's very first dispatch (third member joined) already made one for today.
    await prisma.photoChallenge.deleteMany({ where: { groupId, forDate: { not: saturday } } });
    const rows = await prisma.photoChallenge.findMany({ where: { groupId, forDate: saturday } });
    expect(rows).toHaveLength(1);
    challengeId = rows[0]!.id;
    expect(rows[0]).toMatchObject({ status: 'OPEN', submissionsCount: 0, winnerSubmissionId: null });
    // Closes with that day's questions: the next day's dailyTime.
    expect(rows[0]!.closesAt.toISOString()).toBe(zonedToUtc(addDays(saturday, 1), '09:00', TZ).toISOString());
    const question = await prisma.groupQuestion.findFirstOrThrow({ where: { groupId, forDate: saturday, slotKey: 'DAILY' } });
    expect(question.closesAt?.toISOString()).toBe(rows[0]!.closesAt.toISOString());
    const prompt = await prisma.photoPrompt.findUniqueOrThrow({ where: { key: rows[0]!.promptKey } });
    expect(prompt.isActive).toBe(true);
    expect(rows[0]!.prompt).toEqual(prompt.text);

    // Idempotent per group and day.
    expect(await photos.createIfDue(groupId, saturday)).toBeNull();
    expect(await photos.create(groupId, saturday)).toBeNull();
    expect(await prisma.photoChallenge.count({ where: { groupId, forDate: saturday } })).toBe(1);
  });

  it('a WEEKDAYS group gets it on Friday', async () => {
    await prisma.group.update({ where: { id: groupId }, data: { questionDays: 'WEEKDAYS' } });
    try {
      const friday = addDays(saturday, 6);
      expect(await photos.createIfDue(groupId, addDays(saturday, 7))).toBeNull();
      const id = await photos.createIfDue(groupId, friday);
      expect(id).toEqual(expect.any(String));
      const row = await prisma.photoChallenge.findUniqueOrThrow({ where: { id: id! } });
      // Friday's questions stay open until Monday.
      expect(row.closesAt.toISOString()).toBe(zonedToUtc(addDays(friday, 3), '09:00', TZ).toISOString());
      // A new prompt each time while there are unused ones.
      const first = await prisma.photoChallenge.findUniqueOrThrow({ where: { id: challengeId } });
      expect(row.promptKey).not.toBe(first.promptKey);
      await prisma.photoChallenge.delete({ where: { id: id! } });
    } finally {
      await prisma.group.update({ where: { id: groupId }, data: { questionDays: 'EVERY_DAY' } });
    }
  });

  it('overview: open challenge, localised prompt, nothing visible before sending a photo', async () => {
    const row = await prisma.photoChallenge.findUniqueOrThrow({ where: { id: challengeId } });
    const text = row.prompt as Record<string, string>;
    const en = (await api(app, ana).get(base()).expect(200)).body;
    expect(en.recent).toEqual([]);
    expect(en.current).toMatchObject({
      id: challengeId,
      groupId,
      forDate: formatDate(saturday),
      prompt: text.en,
      status: 'OPEN',
      closedAt: null,
      submissionsCount: 0,
      memberCount: 4,
      mySubmission: null,
      canSeePhotos: false,
      submissions: [],
      myVote: null,
      canVote: false,
      winner: null,
    });
    expect(en.current.notSubmitted.map((m: { nickname: string }) => m.nickname).sort()).toEqual(['Ana', 'Dino', 'Mirza', 'Sara']);
    expect((await api(app, sara).get(base()).expect(200)).body.current.prompt).toBe(text.bs);

    // Members only.
    await api(app, outsider).get(base()).expect(404);
    await api(app, outsider).get(`${base()}/${challengeId}`).expect(404);
    await api(app, ana).get(`${base()}/${randomUUID()}`).expect(404);
  });

  it.skipIf(!HAS_STORAGE)('upload: resized to 1600px webp without metadata; non-images are rejected', async () => {
    const big = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: { r: 10, g: 120, b: 200 } } })
      .jpeg()
      .withExif({ IFD0: { Copyright: 'secret owner', Make: 'TestCam' } })
      .toBuffer();
    expect((await sharp(big).metadata()).exif).toBeDefined();

    const res = await upload(ana, big).expect(200);
    const mine = res.body.mySubmission;
    uploaded.push(mine.imageUrl);
    expect(mine).toMatchObject({ width: 1600, height: 800 });
    expect(mine.imageUrl).toContain(`/photos/${groupId}/${challengeId}/`);
    expect(mine.imageUrl.endsWith('.webp')).toBe(true);

    const stored = await fetchStored(mine.imageUrl);
    expect(stored.status).toBe(200);
    const meta = await sharp(Buffer.from(await stored.arrayBuffer())).metadata();
    expect(meta).toMatchObject({ format: 'webp', width: 1600, height: 800 });
    expect(meta.exif).toBeUndefined();

    expect((await upload(sara, Buffer.from('definitely not an image')).expect(400)).body.code).toBe('INVALID_FILE');
    expect((await upload(sara, Buffer.from('plain text'), challengeId, 'text/plain').expect(400)).body.code).toBe('INVALID_FILE');
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
    expect((await upload(sara, svg, challengeId, 'image/svg+xml').expect(400)).body.code).toBe('INVALID_FILE');
    await http().post(`${base()}/${challengeId}/submission`).set('Authorization', `Bearer ${sara.accessToken}`).expect(400);
    await upload(outsider, big).expect(404);
    expect(await prisma.photoSubmission.count({ where: { challengeId } })).toBe(1);
  });

  it('photos are hidden until you send yours', async () => {
    const mine = HAS_STORAGE ? await view(ana) : await put(ana);
    expect(mine).toMatchObject({ submissionsCount: 1, canSeePhotos: true, canVote: false, myVote: null });
    expect(mine.mySubmission).toMatchObject({ id: expect.any(String), imageUrl: expect.any(String), width: expect.any(Number) });
    expect(mine.submissions).toHaveLength(1);
    expect(mine.submissions[0]).toMatchObject({ isMine: true, isWinner: false, votes: null, member: { userId: ana.userId, nickname: 'Ana' } });

    // Sara has not sent hers: she sees the count and who is missing, not the photo.
    const hidden = await view(sara);
    expect(hidden).toMatchObject({ submissionsCount: 1, canSeePhotos: false, submissions: [], mySubmission: null, canVote: false });
    expect(hidden.notSubmitted.map((m: { nickname: string }) => m.nickname).sort()).toEqual(['Dino', 'Mirza', 'Sara']);
    expect(JSON.stringify(hidden)).not.toContain(mine.mySubmission.imageUrl);

    const afterSara = await put(sara);
    expect(afterSara).toMatchObject({ submissionsCount: 2, canSeePhotos: true, canVote: true });
    expect(afterSara.submissions.map((s: Sub) => s.member.nickname)).toEqual(['Ana', 'Sara']);
    await put(mirza);

    const all = await view(ana);
    expect(all.submissions.map((s: Sub) => [s.member.nickname, s.isMine, s.votes])).toEqual([
      ['Ana', true, null],
      ['Sara', false, null],
      ['Mirza', false, null],
    ]);
    expect(all.notSubmitted.map((m: { nickname: string }) => m.nickname)).toEqual(['Dino']);
    expect((await prisma.photoChallenge.findUniqueOrThrow({ where: { id: challengeId } })).submissionsCount).toBe(3);
  });

  it('vote rules: photo first, not your own, one changeable vote, counts only after voting', async () => {
    const all = await view(ana);
    const [a, s, m] = [subOf(all, ana)!, subOf(all, sara)!, subOf(all, mirza)!];

    expect((await vote(dino, s.id).expect(400)).body.code).toBe('PHOTO_SUBMIT_FIRST');
    expect((await vote(ana, a.id).expect(400)).body.code).toBe('PHOTO_OWN_VOTE');
    await vote(ana, randomUUID()).expect(404);
    await vote(outsider, s.id).expect(404);
    await api(app, ana).post(`${base()}/${challengeId}/vote`, {}).expect(400);
    expect(await prisma.photoVote.count({ where: { challengeId } })).toBe(0);

    const voted = (await vote(ana, s.id).expect(200)).body;
    expect(voted.myVote).toBe(s.id);
    expect(votesOf(voted)).toEqual({ Ana: 0, Sara: 1, Mirza: 0 });
    // Mirza has not voted yet: no counts for him.
    expect(votesOf(await view(mirza))).toEqual({ Ana: null, Sara: null, Mirza: null });
    // Never who voted for whom.
    expect(JSON.stringify(voted)).not.toMatch(/voter/i);

    // Changing the vote moves it.
    const changed = (await vote(ana, m.id).expect(200)).body;
    expect(changed.myVote).toBe(m.id);
    expect(votesOf(changed)).toEqual({ Ana: 0, Sara: 0, Mirza: 1 });
    expect(await prisma.photoVote.count({ where: { challengeId } })).toBe(1);

    expect(votesOf((await vote(sara, m.id).expect(200)).body)).toEqual({ Ana: 0, Sara: 0, Mirza: 2 });
    expect(votesOf((await vote(mirza, s.id).expect(200)).body)).toEqual({ Ana: 0, Sara: 1, Mirza: 2 });
    const counts = await prisma.photoSubmission.findMany({ where: { challengeId }, select: { id: true, votesCount: true } });
    expect(Object.fromEntries(counts.map((c) => [c.id, c.votesCount]))).toEqual({ [a.id]: 0, [s.id]: 1, [m.id]: 2 });
  });

  it.skipIf(!HAS_STORAGE)('sending again replaces the photo: old file deleted, its votes reset', async () => {
    const before = subOf(await view(sara), sara)!;
    const res = await upload(sara, await jpeg(640, 480)).expect(200);
    uploaded.push(res.body.mySubmission.imageUrl);
    expect(res.body.mySubmission).toMatchObject({ id: before.id, width: 640, height: 480 });
    expect(res.body.mySubmission.imageUrl).not.toBe(before.imageUrl);
    expect(res.body.submissionsCount).toBe(3);
    // Sara's own vote (for Mirza) stays; Mirza's vote for the old photo is gone.
    expect(votesOf(res.body)).toEqual({ Ana: 0, Sara: 0, Mirza: 2 });
    expect((await view(mirza)).myVote).toBeNull();
    await expectStored(before.imageUrl, false);
    await expectStored(res.body.mySubmission.imageUrl, true);

    expect(votesOf((await vote(mirza, before.id).expect(200)).body)).toEqual({ Ana: 0, Sara: 1, Mirza: 2 });
  });

  it('taking my photo back removes the votes it got and my own vote', async () => {
    const mine = (await put(dino)).mySubmission;
    const s = subOf(await view(ana), sara)!;
    expect(votesOf((await vote(dino, s.id).expect(200)).body)).toMatchObject({ Sara: 2, Dino: 0 });
    // Somebody votes for Dino's photo.
    expect(votesOf((await vote(mirza, mine.id).expect(200)).body)).toMatchObject({ Sara: 1, Dino: 1 });

    const res = (await api(app, dino).delete(`${base()}/${challengeId}/submission`).expect(200)).body;
    expect(res).toMatchObject({ mySubmission: null, canSeePhotos: false, submissions: [], submissionsCount: 3, myVote: null });
    expect(await prisma.photoSubmission.count({ where: { id: mine.id } })).toBe(0);
    expect(await prisma.photoVote.count({ where: { challengeId, userId: { in: [dino.userId, mirza.userId] } } })).toBe(0);
    await expectStored(mine.imageUrl, false);
    await api(app, dino).delete(`${base()}/${challengeId}/submission`).expect(404);

    expect(votesOf((await vote(mirza, s.id).expect(200)).body)).toEqual({ Ana: 0, Sara: 1, Mirza: 2 });
  });

  it('moderation: report a photo → queue shows it → DELETE_CONTENT removes it', async () => {
    const bad = (await put(dino)).mySubmission;
    const before = await view(ana);
    const [s, m] = [subOf(before, sara)!, subOf(before, mirza)!];
    await vote(dino, m.id).expect(200);
    expect(votesOf((await vote(sara, bad.id).expect(200)).body)).toEqual({ Ana: 0, Sara: 1, Mirza: 2, Dino: 1 });

    const report = { targetType: 'PHOTO', targetId: bad.id, groupId, reason: 'SEXUAL' };
    await api(app, ana).post('/v1/reports', report).expect(200);
    await api(app, mirza).post('/v1/reports', { ...report, reason: 'OTHER', details: 'not ok' }).expect(200);
    expect((await api(app, dino).post('/v1/reports', report).expect(400)).body.code).toBe('INVALID_REPORT_TARGET');
    await api(app, outsider).post('/v1/reports', report).expect(404);
    await api(app, ana).post('/v1/reports', { ...report, targetId: randomUUID() }).expect(404);

    const queue = await admin().get('/v1/admin/reports?status=OPEN&targetType=PHOTO&pageSize=100').expect(200);
    const item = queue.body.items.find((r: { targetId: string; reporter: { id: string } }) => r.targetId === bad.id && r.reporter.id === ana.userId);
    const row = await prisma.photoChallenge.findUniqueOrThrow({ where: { id: challengeId } });
    expect(item).toMatchObject({
      targetType: 'PHOTO',
      openReportsOnTarget: 2,
      target: {
        exists: true,
        group: { id: groupId, deleted: false },
        photo: {
          id: bad.id,
          imageUrl: bad.imageUrl,
          uploader: { id: dino.userId },
          uploaderNickname: 'Dino',
          challengeId,
          forDate: formatDate(saturday),
          // In the group's language (created by Ana, en).
          prompt: (row.prompt as Record<string, string>).en,
          challengeStatus: 'OPEN',
          votes: 1,
          removed: false,
        },
      },
    });
    // The group and the uploader show the report in their dashboard details.
    const grp = await admin().get(`/v1/admin/groups/${groupId}`).expect(200);
    expect(grp.body.reports.filter((r: { targetId: string }) => r.targetId === bad.id)).toHaveLength(2);
    const usr = await admin().get(`/v1/admin/users/${dino.userId}`).expect(200);
    expect(usr.body.reportsAgainst.map((r: { targetId: string }) => r.targetId)).toContain(bad.id);

    const res = await admin().post(`/v1/admin/reports/${item.id}/resolve`, { action: 'DELETE_CONTENT', note: 'nudity' }).expect(200);
    expect(res.body).toMatchObject({
      alsoResolved: 1,
      report: { status: 'ACTIONED', target: { photo: { id: bad.id, removed: true, imageUrl: null, votes: 0 } } },
    });
    expect((await prisma.photoSubmission.findUniqueOrThrow({ where: { id: bad.id } })).removedAt).not.toBeNull();
    await expectStored(bad.imageUrl, false);
    const actions = (await prisma.auditLog.findMany({ where: { entityId: { in: [item.id, bad.id] } } })).map((l) => l.action);
    expect(actions.sort()).toEqual(['photo.remove', 'report.resolve']);
    expect((await admin().post(`/v1/admin/reports/${item.id}/resolve`, { action: 'DISMISS' }).expect(409)).body.code).toBe('INVALID_STATE');

    // Gone for everyone: the photo, the vote it got (Sara's) and the uploader's own vote (for Mirza).
    const after = await view(ana);
    expect(after.submissionsCount).toBe(3);
    expect(votesOf(after)).toEqual({ Ana: 0, Sara: 1, Mirza: 1 });
    expect((await view(sara)).myVote).toBeNull();
    expect(await view(dino)).toMatchObject({ mySubmission: null, canSeePhotos: false, submissions: [], myVote: null });
    expect(after.notSubmitted.map((x: { nickname: string }) => x.nickname)).toEqual(['Dino']);
    expect((await vote(dino, s.id).expect(400)).body.code).toBe('PHOTO_SUBMIT_FIRST');
    // A removed photo can't be reported or voted for anymore.
    await api(app, ana).post('/v1/reports', report).expect(404);
    await vote(sara, bad.id).expect(404);

    expect(votesOf((await vote(sara, m.id).expect(200)).body)).toEqual({ Ana: 0, Sara: 1, Mirza: 2 });
  });

  it('feature flag off → 400 FEATURE_DISABLED and no new challenges', async () => {
    const before = await prisma.appConfig.findUnique({ where: { key: 'features' } });
    const value = { ...(before?.value as Record<string, unknown> | undefined), photoChallenge: false };
    await prisma.appConfig.upsert({ where: { key: 'features' }, create: { key: 'features', value }, update: { value } });
    try {
      expect((await api(app, ana).get(base()).expect(400)).body.code).toBe('FEATURE_DISABLED');
      expect((await api(app, ana).get(`${base()}/${challengeId}`).expect(400)).body.code).toBe('FEATURE_DISABLED');
      expect((await vote(ana, randomUUID()).expect(400)).body.code).toBe('FEATURE_DISABLED');
      expect((await api(app, ana).delete(`${base()}/${challengeId}/submission`).expect(400)).body.code).toBe('FEATURE_DISABLED');
      expect(await photos.createIfDue(groupId, addDays(saturday, 7))).toBeNull();
    } finally {
      if (before) await prisma.appConfig.update({ where: { key: 'features' }, data: { value: before.value as object } });
      else await prisma.appConfig.delete({ where: { key: 'features' } });
    }
    await api(app, ana).get(base()).expect(200);
  });

  it('close: most votes wins, coins once, nothing can change afterwards', async () => {
    const open = await view(ana);
    const [a, m] = [subOf(open, ana)!, subOf(open, mirza)!];
    const balance = async () => (await prisma.user.findUniqueOrThrow({ where: { id: mirza.userId } })).coinBalance;
    const coinsBefore = await balance();

    // Time is up but the worker has not run yet: writes are already refused.
    await prisma.photoChallenge.update({ where: { id: challengeId }, data: { closesAt: new Date(Date.now() - 60_000) } });
    expect((await vote(sara, a.id).expect(409)).body.code).toBe('PHOTO_CLOSED');
    expect((await api(app, sara).delete(`${base()}/${challengeId}/submission`).expect(409)).body.code).toBe('PHOTO_CLOSED');
    if (HAS_STORAGE) expect((await upload(dino, await jpeg()).expect(409)).body.code).toBe('PHOTO_CLOSED');
    expect((await view(ana)).canVote).toBe(false);

    expect(await closer.closeDue()).toBeGreaterThanOrEqual(1);
    const row = await prisma.photoChallenge.findUniqueOrThrow({ where: { id: challengeId } });
    expect(row).toMatchObject({ status: 'CLOSED', winnerSubmissionId: m.id, submissionsCount: 3 });
    expect(row.closedAt).not.toBeNull();
    expect(await balance()).toBe(coinsBefore + 20);
    const ledger = await prisma.coinTransaction.findMany({ where: { refType: 'photoChallenge', refId: challengeId } });
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ userId: mirza.userId, amount: 20, reason: 'PHOTO_WIN', idempotencyKey: `photo-win:${challengeId}` });

    // Closing again does nothing — not even when the row is reopened by hand (idempotency key).
    expect(await closer.close(challengeId)).toBe(false);
    await prisma.photoChallenge.update({ where: { id: challengeId }, data: { status: 'OPEN' } });
    expect(await closer.close(challengeId)).toBe(true);
    expect(await balance()).toBe(coinsBefore + 20);
    expect(await prisma.coinTransaction.count({ where: { refType: 'photoChallenge', refId: challengeId } })).toBe(1);

    // Everyone sees everything now, also Dino who has no photo: most votes first.
    const closed = await view(dino);
    expect(closed).toMatchObject({ status: 'CLOSED', canSeePhotos: true, canVote: false, mySubmission: null });
    expect(closed.submissions.map((s: Sub) => [s.member.nickname, s.votes, s.isWinner])).toEqual([
      ['Mirza', 2, true],
      ['Sara', 1, false],
      ['Ana', 0, false],
    ]);
    expect(closed.winner).toEqual({ submissionId: m.id, member: { userId: mirza.userId, nickname: 'Mirza', avatarUrl: null } });

    expect((await vote(sara, a.id).expect(409)).body.code).toBe('PHOTO_CLOSED');
    expect((await api(app, ana).delete(`${base()}/${challengeId}/submission`).expect(409)).body.code).toBe('PHOTO_CLOSED');
  });

  it('overview: a closed challenge stays current for 3 days, then only in recent', async () => {
    const fresh = (await api(app, sara).get(base()).expect(200)).body;
    expect(fresh.current).toMatchObject({ id: challengeId, status: 'CLOSED' });
    const m = subOf(fresh.current, mirza)!;
    expect(fresh.recent).toEqual([
      {
        id: challengeId,
        forDate: formatDate(saturday),
        prompt: fresh.current.prompt,
        submissionsCount: 3,
        winner: { member: { userId: mirza.userId, nickname: 'Mirza', avatarUrl: null }, imageUrl: m.imageUrl },
      },
    ]);

    await prisma.photoChallenge.update({ where: { id: challengeId }, data: { closedAt: new Date(Date.now() - 4 * 86_400_000) } });
    const later = (await api(app, sara).get(base()).expect(200)).body;
    expect(later.current).toBeNull();
    expect(later.recent).toHaveLength(1);
  });

  it('no winner without a vote or with a single photo', async () => {
    const id = (await photos.create(groupId, addDays(saturday, 7)))!;
    await put(ana, id);
    await put(sara, id);
    expect(await closer.close(id)).toBe(true);
    const row = await prisma.photoChallenge.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ status: 'CLOSED', winnerSubmissionId: null, submissionsCount: 2 });
    expect(await prisma.coinTransaction.count({ where: { refType: 'photoChallenge', refId: id } })).toBe(0);
    expect((await view(ana, id)).winner).toBeNull();
    // The second prompt was used before the first one comes around again.
    expect(row.promptKey).not.toBe((await prisma.photoChallenge.findUniqueOrThrow({ where: { id: challengeId } })).promptKey);
  });

  it('retention: photos of long-closed challenges are deleted, the challenge row stays', async () => {
    const subs = await prisma.photoSubmission.findMany({ where: { challengeId }, select: { imageUrl: true, removedAt: true } });
    expect(subs.length).toBeGreaterThanOrEqual(3);
    // Closed 89 days ago: kept.
    await prisma.photoChallenge.update({ where: { id: challengeId }, data: { closedAt: new Date(Date.now() - 89 * 86_400_000) } });
    await photos.cleanup();
    expect(await prisma.photoSubmission.count({ where: { challengeId } })).toBe(subs.length);

    await prisma.photoChallenge.update({ where: { id: challengeId }, data: { closedAt: new Date(Date.now() - 91 * 86_400_000) } });
    expect(await photos.cleanup()).toBeGreaterThanOrEqual(subs.length);
    expect(await prisma.photoSubmission.count({ where: { challengeId } })).toBe(0);
    expect(await prisma.photoVote.count({ where: { challengeId } })).toBe(0);
    for (const s of subs.filter((x) => !x.removedAt)) await expectStored(s.imageUrl, false);
    const row = await prisma.photoChallenge.findUniqueOrThrow({ where: { id: challengeId } });
    expect(row).toMatchObject({ status: 'CLOSED', submissionsCount: 3 });
    // Still listed, without a winner photo.
    const recent = (await api(app, sara).get(base()).expect(200)).body.recent;
    expect(recent.find((r: { id: string }) => r.id === challengeId)).toMatchObject({ submissionsCount: 3, winner: null });
  });

  it('account deletion removes the user’s photos and open votes; group deletion removes the rest', async () => {
    const id = (await photos.create(groupId, addDays(saturday, 14)))!;
    const anaPhoto = (await put(ana, id)).mySubmission;
    const saraPhoto = (await put(sara, id)).mySubmission;
    const mirzaPhoto = (await put(mirza, id)).mySubmission;
    await vote(sara, anaPhoto.id, id).expect(200);
    await vote(ana, saraPhoto.id, id).expect(200);
    await vote(mirza, saraPhoto.id, id).expect(200);
    expect(votesOf(await view(mirza, id))).toEqual({ Ana: 1, Sara: 2, Mirza: 0 });

    await api(app, ana).delete('/v1/me').expect(200);
    expect(await prisma.photoSubmission.count({ where: { userId: ana.userId } })).toBe(0);
    expect(await prisma.photoVote.count({ where: { userId: ana.userId, challengeId: id } })).toBe(0);
    await expectStored(anaPhoto.imageUrl, false);
    await expectStored(saraPhoto.imageUrl, true);
    const after = await view(mirza, id);
    expect(after.submissionsCount).toBe(2);
    expect(votesOf(after)).toEqual({ Sara: 1, Mirza: 0 });
    // Sara's vote went with Ana's photo.
    expect((await view(sara, id)).myVote).toBeNull();

    // Ana was the admin → Sara (longest-standing member) took over and deletes the group.
    await api(app, sara).delete(`/v1/groups/${groupId}`).expect(200);
    // Files are removed in the background; the hourly cleanup would catch them too.
    for (let i = 0; i < 50 && (await prisma.photoSubmission.count({ where: { challenge: { groupId } } })) > 0; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(await prisma.photoSubmission.count({ where: { challenge: { groupId } } })).toBe(0);
    await expectStored(saraPhoto.imageUrl, false);
    await expectStored(mirzaPhoto.imageUrl, false);
    expect(await prisma.photoChallenge.count({ where: { groupId } })).toBeGreaterThanOrEqual(3);
  });
});
