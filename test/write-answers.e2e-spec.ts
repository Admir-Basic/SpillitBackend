import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { hashPassword } from '../src/admin/core/password.js';
import { localDate } from '../src/common/time.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { DispatchService } from '../src/questions/dispatch.service.js';
import { api, createTestApp, signUp, type TestUser } from './helpers.js';

interface Written {
  id: string;
  text: string | null;
  author: { userId: string; nickname: string } | null;
  likes: number;
  likedByMe: boolean;
  isMine: boolean;
  isBest: boolean;
  removed: boolean;
  createdAt: string | null;
}

/** "Napiši odgovor" (PLAN §3.14): WRITE questions — visibility, anonymity, "best answer" vote, report + removal. */
describe('Write answers (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let ana: TestUser;
  let bojan: TestUser;
  let cana: TestUser;
  let dino: TestUser;
  let outsider: TestUser;
  let groupId: string;
  let ownerToken: string;
  const owner = { email: `write-${randomUUID()}@spillit.test`, password: 'write-answers-e2e-pass' };
  const bannedWord = `zabranjeno${randomUUID().slice(0, 8)}`;
  let packId: string | null = null;
  let savedFeatures: Prisma.JsonValue | undefined;

  const http = () => request(app.getHttpServer());
  const admin = () => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${ownerToken}`),
    post: (url: string, body?: object) => http().post(url).set('Authorization', `Bearer ${ownerToken}`).send(body ?? {}),
  });
  const base = (qid: string) => `/v1/groups/${groupId}/questions/${qid}`;

  /** Inserts an OPEN WRITE question directly (the dispatcher is covered separately below). */
  async function addWrite(slotKey: string, isAnonymous = false): Promise<string> {
    const q = await prisma.groupQuestion.create({
      data: {
        groupId,
        source: 'DAILY',
        slotKey,
        forDate: localDate('Europe/Sarajevo'),
        status: 'OPEN',
        type: 'WRITE',
        renderedText: { en: 'Describe this group in three words.', bs: 'Opiši ovu ekipu u tri riječi.' },
        options: [],
        isAnonymous,
      },
    });
    return q.id;
  }
  const get = async (user: TestUser, qid: string) => (await api(app, user).get(base(qid)).expect(200)).body;
  const write = (user: TestUser, qid: string, text: string, extra: object = {}) =>
    api(app, user).post(`${base(qid)}/answer`, { text, ...extra });
  const like = (user: TestUser, qid: string, answerId: string) => api(app, user).post(`${base(qid)}/answers/${answerId}/like`);
  const list = (body: { writtenAnswers: Written[] | null }) => body.writtenAnswers ?? [];
  const byText = (body: { writtenAnswers: Written[] | null }, text: string) => list(body).find((a) => a.text === text)!;
  const close = (qid: string) => prisma.groupQuestion.update({ where: { id: qid }, data: { status: 'CLOSED', closedAt: new Date() } });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    [ana, bojan, cana, dino, outsider] = await Promise.all([signUp(app, 'en'), signUp(app), signUp(app), signUp(app), signUp(app)]);
    const g = await api(app, ana)
      .post('/v1/groups', { name: 'Writers', nickname: 'Ana', dailyTime: '21:00', timezone: 'Europe/Sarajevo' })
      .expect(201);
    groupId = g.body.id;
    for (const [user, nickname] of [[bojan, 'Bojan'], [cana, 'Cana'], [dino, 'Dino']] as const) {
      await api(app, user).post('/v1/groups/join', { inviteCode: g.body.inviteCode, nickname }).expect(200);
    }
    await prisma.adminUser.create({ data: { email: owner.email, role: 'OWNER', passwordHash: await hashPassword(owner.password) } });
    ownerToken = (await http().post('/v1/admin/auth/login').send(owner).expect(200)).body.accessToken;
    await prisma.bannedWord.create({ data: { locale: 'bs', word: bannedWord } });
    savedFeatures = (await prisma.appConfig.findUnique({ where: { key: 'features' } }))?.value;
  });

  afterAll(async () => {
    if (savedFeatures === undefined) await prisma.appConfig.deleteMany({ where: { key: 'features' } });
    else await prisma.appConfig.update({ where: { key: 'features' }, data: { value: savedFeatures as Prisma.InputJsonValue } });
    await prisma.bannedWord.deleteMany({ where: { word: bannedWord } });
    await prisma.report.deleteMany({ where: { reporterId: { in: [ana, bojan, cana, dino, outsider].map((x) => x.userId) } } });
    if (groupId) await prisma.group.delete({ where: { id: groupId } });
    if (packId) {
      await prisma.questionTemplate.deleteMany({ where: { packId } });
      await prisma.pack.delete({ where: { id: packId } });
    }
    const admins = await prisma.adminUser.findMany({ where: { email: owner.email } });
    await prisma.auditLog.deleteMany({ where: { adminId: { in: admins.map((a) => a.id) } } });
    await prisma.adminUser.deleteMany({ where: { id: { in: admins.map((a) => a.id) } } });
    await prisma.user.deleteMany({ where: { id: { in: [ana, bojan, cana, dino, outsider].map((x) => x.userId) } } });
    await app.close();
  });

  describe('named question', () => {
    let qid: string;

    it('has no options, takes no prediction and validates the text', async () => {
      qid = await addWrite('TEST:WRITE:1');
      const q = await get(ana, qid);
      expect(q).toMatchObject({ type: 'WRITE', options: [], multiSelect: false, canPredict: false, myAnswer: null, results: null, writtenAnswers: null });

      const bad = async (body: object) => (await api(app, ana).post(`${base(qid)}/answer`, body).expect(400)).body.code;
      expect(await bad({})).toBe('INVALID_CHOICE');
      expect(await bad({ text: '   ' })).toBe('INVALID_CHOICE');
      expect(await bad({ text: 'x'.repeat(141) })).toBe('INVALID_CHOICE');
      expect(await bad({ text: 'fine', prediction: 'yes' })).toBe('INVALID_CHOICE');
      expect(await bad({ text: `Ovo je ${bannedWord.toUpperCase()}!` })).toBe('TEXT_NOT_ALLOWED');
      expect((await get(ana, qid)).answersCount).toBe(0);
    });

    it("other answers appear only after sending one's own; the answer cannot be changed", async () => {
      const mine = (await write(ana, qid, '  Loud,  late\nand loyal  ').expect(200)).body;
      expect(mine.myAnswer).toEqual([]);
      expect(mine.coinsEarned).toBeGreaterThan(0);
      expect(mine.results).toMatchObject({ totalVotes: 1, hidden: false, options: [], winnerKeys: [] });
      expect(list(mine)).toHaveLength(1);
      expect(list(mine)[0]).toMatchObject({
        text: 'Loud, late and loyal',
        author: { userId: ana.userId, nickname: 'Ana' },
        likes: 0,
        likedByMe: false,
        isMine: true,
        isBest: false,
        removed: false,
      });
      expect(list(mine)[0]!.createdAt).not.toBeNull();
      expect((await write(ana, qid, 'Second try').expect(409)).body.code).toBe('ALREADY_ANSWERED');

      // Bojan has not answered: nothing to read, not even the count of who wrote what.
      const before = await get(bojan, qid);
      expect(before).toMatchObject({ answersCount: 1, myAnswer: null, results: null, writtenAnswers: null });

      const after = (await write(bojan, qid, 'Chaos with snacks').expect(200)).body;
      expect(list(after).map((a) => [a.text, a.author?.nickname, a.isMine])).toEqual([
        ['Loud, late and loyal', 'Ana', false],
        ['Chaos with snacks', 'Bojan', true],
      ]);
      expect(after.results.notAnswered.map((m: { nickname: string }) => m.nickname).sort()).toEqual(['Cana', 'Dino']);
    });

    it('public answer ids are not the database ids', async () => {
      const rows = await prisma.answer.findMany({ where: { groupQuestionId: qid }, select: { id: true } });
      const shown = list(await get(ana, qid)).map((a) => a.id);
      expect(shown).toHaveLength(2);
      for (const r of rows) expect(shown).not.toContain(r.id);
    });

    it('best answer: one like per member, not for yourself, only after answering, movable while open', async () => {
      const a = byText(await get(bojan, qid), 'Loud, late and loyal');
      const b = byText(await get(bojan, qid), 'Chaos with snacks');

      expect((await like(bojan, qid, b.id).expect(400)).body.code).toBe('INVALID_CHOICE');
      expect((await like(cana, qid, a.id).expect(400)).body.code).toBe('CHAT_LOCKED');
      await like(outsider, qid, a.id).expect(404);
      await like(bojan, qid, randomUUID()).expect(404);

      const liked = (await like(bojan, qid, a.id).expect(200)).body;
      expect(byText(liked, 'Loud, late and loyal')).toMatchObject({ likes: 1, likedByMe: true });
      // Ana sees the like on her answer, but it is not hers.
      expect(byText(await get(ana, qid), 'Loud, late and loyal')).toMatchObject({ likes: 1, likedByMe: false, isBest: false });

      await write(cana, qid, 'Three words exactly').expect(200);
      const c = byText(await get(bojan, qid), 'Three words exactly');
      // Liking again moves the single vote.
      const moved = (await like(bojan, qid, c.id).expect(200)).body;
      expect(list(moved).map((x) => [x.text, x.likes, x.likedByMe])).toEqual([
        ['Loud, late and loyal', 0, false],
        ['Chaos with snacks', 0, false],
        ['Three words exactly', 1, true],
      ]);
      const none = (await api(app, bojan).delete(`${base(qid)}/answers/like`).expect(200)).body;
      expect(list(none).every((x) => x.likes === 0 && !x.likedByMe)).toBe(true);

      await like(bojan, qid, c.id).expect(200);
      await like(ana, qid, c.id).expect(200);
      await like(cana, qid, a.id).expect(200);
      // The stored answer keeps the text next to the like.
      const row = await prisma.answer.findUniqueOrThrow({ where: { groupQuestionId_userId: { groupQuestionId: qid, userId: bojan.userId } } });
      expect(row.choice).toMatchObject({ text: 'Chaos with snacks' });
      expect((row.choice as { likedAnswerId?: string }).likedAnswerId).toBeTruthy();
    });

    it('closed: everyone reads the answers, the most liked one is best, likes are frozen', async () => {
      await close(qid);
      // Dino never answered.
      const q = await get(dino, qid);
      expect(q.myAnswer).toBeNull();
      expect(list(q).map((x) => [x.text, x.likes, x.isBest, x.isMine])).toEqual([
        ['Loud, late and loyal', 1, false, false],
        ['Chaos with snacks', 0, false, false],
        ['Three words exactly', 2, true, false],
      ]);
      const c = byText(q, 'Three words exactly');
      expect((await like(cana, qid, byText(q, 'Chaos with snacks').id).expect(409)).body.code).toBe('QUESTION_CLOSED');
      expect((await api(app, ana).delete(`${base(qid)}/answers/like`).expect(409)).body.code).toBe('QUESTION_CLOSED');
      expect((await write(dino, qid, 'Too late').expect(409)).body.code).toBe('QUESTION_CLOSED');
      expect(byText(await get(ana, qid), 'Three words exactly')).toMatchObject({ id: c.id, likes: 2, likedByMe: true });
    });

    it('history and today list a WRITE question like any other', async () => {
      const h = await api(app, ana).get(`/v1/groups/${groupId}/history`).expect(200);
      expect(h.body.items.find((i: { id: string }) => i.id === qid)).toMatchObject({ type: 'WRITE', answersCount: 3, answeredByMe: true });
      await api(app, ana).get(`/v1/groups/${groupId}/today`).expect(200);
    });
  });

  describe('anonymous question', () => {
    let qid: string;

    it('below the minimum number of answers each member sees only their own', async () => {
      qid = await addWrite('TEST:WRITE:ANON', true);
      await write(ana, qid, 'Secret one').expect(200);
      const b = (await write(bojan, qid, 'Secret two').expect(200)).body;
      expect(b.results).toMatchObject({ totalVotes: 2, hidden: true, minVotesToShow: 3 });
      expect(list(b).map((x) => [x.text, x.isMine, x.author, x.createdAt])).toEqual([['Secret two', true, null, null]]);
      expect(list(await get(ana, qid)).map((x) => x.text)).toEqual(['Secret one']);
      expect((await get(cana, qid)).writtenAnswers).toBeNull();
    });

    it('never returns the author, the time or anything tied to the writing order', async () => {
      await write(cana, qid, 'Secret three').expect(200);
      const views = await Promise.all([ana, bojan, cana].map((user) => get(user, qid)));
      for (const v of views) {
        expect(v.results.hidden).toBe(false);
        expect(list(v)).toHaveLength(3);
        expect(list(v).every((x) => x.author === null && x.createdAt === null)).toBe(true);
        expect(list(v).filter((x) => x.isMine)).toHaveLength(1);
      }
      // Same order for everyone, and stable between reads.
      const order = list(views[0]).map((x) => x.id);
      expect(list(views[1]).map((x) => x.id)).toEqual(order);
      expect(list(await get(cana, qid)).map((x) => x.id)).toEqual(order);

      // Nothing in the response identifies a writer: no user id of another member next to an answer, no database
      // answer id (UUID v7 = creation time).
      const rows = await prisma.answer.findMany({ where: { groupQuestionId: qid }, select: { id: true } });
      const json = JSON.stringify(list(views[0]));
      for (const r of rows) expect(json).not.toContain(r.id);
      for (const user of [ana, bojan, cana]) expect(json).not.toContain(user.userId);

      // Likes work the same way and stay anonymous.
      const target = byText(views[0], 'Secret two');
      const liked = (await like(ana, qid, target.id).expect(200)).body;
      expect(byText(liked, 'Secret two')).toMatchObject({ likes: 1, likedByMe: true, author: null });
      expect(byText(await get(bojan, qid), 'Secret two')).toMatchObject({ likes: 1, likedByMe: false, isMine: true });
    });

    it('still anonymous after closing, for members who did not answer too', async () => {
      await close(qid);
      const q = await get(dino, qid);
      expect(list(q)).toHaveLength(3);
      expect(list(q).every((x) => x.author === null && x.createdAt === null && !x.isMine)).toBe(true);
      expect(byText(q, 'Secret two').isBest).toBe(true);
    });
  });

  describe('reports and moderation', () => {
    let qid: string;

    it('report a written answer → the queue shows the text → DELETE_CONTENT blanks it, the vote stays', async () => {
      qid = await addWrite('TEST:WRITE:MOD');
      await write(ana, qid, 'Something rude about Dino').expect(200);
      await write(bojan, qid, 'A perfectly nice answer').expect(200);
      await write(cana, qid, 'Mine is fine too').expect(200);
      const seen = await get(bojan, qid);
      const bad = byText(seen, 'Something rude about Dino');
      await like(cana, qid, bad.id).expect(200);
      // Ana (the author of the bad answer) has a like of her own that must survive the removal.
      await like(ana, qid, byText(seen, 'A perfectly nice answer').id).expect(200);

      const report = { targetType: 'ANSWER', targetId: bad.id, groupId, reason: 'HARASSMENT' };
      await api(app, bojan).post('/v1/reports', report).expect(200);
      await api(app, cana).post('/v1/reports', { ...report, reason: 'OTHER', details: 'not ok' }).expect(200);
      expect((await api(app, ana).post('/v1/reports', report).expect(400)).body.code).toBe('INVALID_REPORT_TARGET');
      await api(app, outsider).post('/v1/reports', report).expect(404);
      await api(app, bojan).post('/v1/reports', { ...report, targetId: randomUUID() }).expect(404);

      const row = await prisma.answer.findUniqueOrThrow({ where: { groupQuestionId_userId: { groupQuestionId: qid, userId: ana.userId } } });
      const queue = await admin().get('/v1/admin/reports?status=OPEN&targetType=ANSWER&pageSize=100').expect(200);
      const item = queue.body.items.find((r: { targetId: string; reporter: { id: string } }) => r.targetId === row.id && r.reporter.id === bojan.userId);
      expect(item).toMatchObject({
        targetType: 'ANSWER',
        openReportsOnTarget: 2,
        target: {
          exists: true,
          label: 'Something rude about Dino',
          group: { id: groupId, deleted: false },
          answer: {
            id: row.id,
            text: 'Something rude about Dino',
            removed: false,
            author: { id: ana.userId },
            authorNickname: 'Ana',
            questionId: qid,
            questionText: 'Describe this group in three words.',
            isAnonymous: false,
          },
        },
      });
      const grp = await admin().get(`/v1/admin/groups/${groupId}`).expect(200);
      expect(grp.body.reports.filter((r: { targetId: string }) => r.targetId === row.id)).toHaveLength(2);
      const usr = await admin().get(`/v1/admin/users/${ana.userId}`).expect(200);
      expect(usr.body.reportsAgainst.map((r: { targetId: string }) => r.targetId)).toContain(row.id);

      const res = await admin().post(`/v1/admin/reports/${item.id}/resolve`, { action: 'DELETE_CONTENT', note: 'rude' }).expect(200);
      expect(res.body).toMatchObject({
        alsoResolved: 1,
        report: { status: 'ACTIONED', target: { exists: true, label: null, answer: { text: null, removed: true } } },
      });

      const after = await get(bojan, qid);
      expect(after.answersCount).toBe(3);
      expect(after.results.totalVotes).toBe(3);
      const removed = list(after).find((x) => x.removed)!;
      expect(removed).toMatchObject({ id: bad.id, text: null, likes: 0, likedByMe: false, author: { nickname: 'Ana' } });
      // Ana still counts as having answered and keeps her own like; the text is gone from the database.
      const anaView = await get(ana, qid);
      expect(anaView.myAnswer).toEqual([]);
      expect(byText(anaView, 'A perfectly nice answer')).toMatchObject({ likes: 1, likedByMe: true });
      const stored = await prisma.answer.findUniqueOrThrow({ where: { id: row.id } });
      expect(stored.choice).toMatchObject({ text: '', removed: true });
      expect(JSON.stringify(stored.choice)).not.toContain('rude');

      // A removed answer can be neither liked nor reported again.
      await like(bojan, qid, bad.id).expect(404);
      await api(app, bojan).post('/v1/reports', report).expect(404);
      await close(qid);
      expect(list(await get(dino, qid)).find((x) => x.removed)).toMatchObject({ isBest: false, likes: 0 });
    });

    it('BAN_USER on an answer report bans its author', async () => {
      const q2 = await addWrite('TEST:WRITE:BAN');
      await write(dino, q2, 'Banworthy').expect(200);
      const seen = (await write(cana, q2, 'Fine').expect(200)).body;
      await api(app, cana)
        .post('/v1/reports', { targetType: 'ANSWER', targetId: byText(seen, 'Banworthy').id, groupId, reason: 'HATE' })
        .expect(200);
      const row = await prisma.answer.findUniqueOrThrow({ where: { groupQuestionId_userId: { groupQuestionId: q2, userId: dino.userId } } });
      const queue = await admin().get('/v1/admin/reports?status=OPEN&targetType=ANSWER&pageSize=100').expect(200);
      const item = queue.body.items.find((r: { targetId: string }) => r.targetId === row.id);
      await admin().post(`/v1/admin/reports/${item.id}/resolve`, { action: 'BAN_USER' }).expect(200);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: dino.userId } })).bannedAt).not.toBeNull();
    });
  });

  describe('dispatch and content', () => {
    it('the dispatcher serves WRITE templates, but not while features.writeAnswers is off', async () => {
      const pack = await prisma.pack.create({
        data: { slug: `write-e2e-${randomUUID().slice(0, 8)}`, name: { en: 'Write e2e' }, priceCoins: 0, isActive: false },
      });
      packId = pack.id;
      await prisma.questionTemplate.create({
        data: { packId: pack.id, type: 'WRITE', text: { en: 'Write something nice.' }, minMembers: 3, weight: 1 },
      });
      const dispatch = app.get(DispatchService, { strict: false });
      const open = async () => {
        const gp = await prisma.groupPack.create({
          data: { groupId, packId: pack.id, paidWith: 'FREE', totalQuestions: 1, remainingQuestions: 1 },
        });
        return prisma.$transaction((tx) => dispatch.openPackNow(tx, gp.id));
      };

      const features = (savedFeatures ?? {}) as Record<string, unknown>;
      await prisma.appConfig.upsert({
        where: { key: 'features' },
        create: { key: 'features', value: { ...features, writeAnswers: false } },
        update: { value: { ...features, writeAnswers: false } },
      });
      expect(await open()).toBeNull();

      await prisma.appConfig.update({ where: { key: 'features' }, data: { value: { ...features, writeAnswers: true } } });
      const questionId = await open();
      expect(questionId).not.toBeNull();
      const q = await prisma.groupQuestion.findUniqueOrThrow({ where: { id: questionId! } });
      expect(q).toMatchObject({ type: 'WRITE', status: 'WAITING', options: [] });
      const revealed = await api(app, ana).post(`${base(q.id)}/reveal`).expect(200);
      expect(revealed.body).toMatchObject({ type: 'WRITE', text: 'Write something nice.', options: [] });
    });

    it('admin: WRITE takes no options and cannot live in a QUICK pack', async () => {
      const text = (en: string) => ({ en });
      const created = await admin()
        .post(`/v1/admin/packs/${packId}/questions`, { type: 'WRITE', text: text('Admin-made write question') })
        .expect(201);
      expect(created.body).toMatchObject({ type: 'WRITE', options: null });
      await admin()
        .post(`/v1/admin/packs/${packId}/questions`, {
          type: 'WRITE',
          text: text('With options'),
          options: [{ key: 'a', label: text('A') }],
        })
        .expect(400);

      const csv = 'type,text_en,text_bs\r\nWRITE,Imported write question,Uvezeno pitanje\r\n';
      const imported = await admin().post(`/v1/admin/packs/${packId}/questions/import`, { format: 'csv', content: csv, dryRun: false });
      expect(imported.body).toMatchObject({ created: 1, errors: [] });
      const exported = await admin().get(`/v1/admin/packs/${packId}/questions/export?format=json`).expect(200);
      expect(exported.body.content).toContain('"type": "WRITE"');

      const quick = await prisma.pack.findFirstOrThrow({ where: { mode: 'QUICK' } });
      const refused = await admin().post(`/v1/admin/packs/${quick.id}/questions`, { type: 'WRITE', text: text(`Not in quick ${randomUUID()}`) }).expect(400);
      expect(refused.body.message).toContain('QUICK');
      const dry = await admin().post(`/v1/admin/packs/${quick.id}/questions/import`, { format: 'csv', content: csv, dryRun: true });
      expect(dry.body.errors).toHaveLength(1);
    });
  });
});
