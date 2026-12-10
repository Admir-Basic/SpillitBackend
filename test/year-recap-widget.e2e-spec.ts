import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { hashPassword } from '../src/admin/core/password.js';
import { localDate } from '../src/common/time.js';
import { YearRecapService } from '../src/recaps/year-recap.service.js';
import type { StoredOption } from '../src/questions/render.js';
import { api, createTestApp, signUp, type TestUser } from './helpers.js';

const TZ = 'Europe/Sarajevo';
/** A past year, so nothing the app does today lands in it. */
const YEAR = 2024;

/** Year in review (PLAN §3.16) + widget data (PLAN §3.18). */
describe('Year recap + widget (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const tag = randomUUID().slice(0, 6);
  const owner = { email: `yr-owner-${tag}@test.local`, password: 'owner-password-1' };
  const support = { email: `yr-support-${tag}@test.local`, password: 'support-password-1' };
  let ownerToken: string;
  let supportToken: string;
  let ana: TestUser;
  let sara: TestUser;
  let mirza: TestUser;
  let outsider: TestUser;
  let groupId: string;
  let recapId: string;
  const q: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const admin = (token: string, body: object = {}) =>
    http().post(`/v1/admin/groups/${groupId}/year-recap`).set('Authorization', `Bearer ${token}`).send(body);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await prisma.adminUser.createMany({
      data: [
        { email: owner.email, role: 'OWNER', passwordHash: await hashPassword(owner.password) },
        { email: support.email, role: 'SUPPORT', passwordHash: await hashPassword(support.password) },
      ],
    });
    ownerToken = (await http().post('/v1/admin/auth/login').send(owner).expect(200)).body.accessToken;
    supportToken = (await http().post('/v1/admin/auth/login').send(support).expect(200)).body.accessToken;
    [ana, sara, mirza, outsider] = await Promise.all([signUp(app, 'en'), signUp(app), signUp(app), signUp(app)]);
  });

  afterAll(async () => {
    if (groupId) await prisma.group.delete({ where: { id: groupId } });
    await prisma.user.deleteMany({ where: { id: { in: [ana, sara, mirza, outsider].filter(Boolean).map((u) => u.userId) } } });
    const admins = await prisma.adminUser.findMany({ where: { email: { in: [owner.email, support.email] } } });
    await prisma.auditLog.deleteMany({ where: { adminId: { in: admins.map((a) => a.id) } } });
    await prisma.adminUser.deleteMany({ where: { id: { in: admins.map((a) => a.id) } } });
    await app.close();
  });

  const member = (u: TestUser, nickname: string): StoredOption => ({ key: u.userId, kind: 'member', userId: u.userId, nickname });
  const yesNo: StoredOption[] = [
    { key: 'yes', kind: 'option', emoji: '👍', label: { en: 'Yes', bs: 'Da' } },
    { key: 'no', kind: 'option', emoji: '👎', label: { en: 'No', bs: 'Ne' } },
  ];

  /** A CLOSED question in YEAR with its answers written directly (closed questions can't be answered through the API). */
  async function closed(
    name: string,
    date: string,
    data: { type: 'PICK_ONE' | 'YES_NO'; isAnonymous?: boolean; options: StoredOption[]; slotKey?: string },
    answers: [TestUser, string][],
  ) {
    const at = new Date(`${date}T10:00:00.000Z`);
    const row = await prisma.groupQuestion.create({
      data: {
        groupId,
        source: 'PINNED',
        slotKey: data.slotKey ?? `TEST:${name}`,
        forDate: new Date(`${date}T00:00:00.000Z`),
        status: 'CLOSED',
        type: data.type,
        isAnonymous: data.isAnonymous ?? false,
        renderedText: { en: `Question ${name}`, bs: `Pitanje ${name}` },
        options: data.options as object[],
        revealedAt: at,
        openedAt: at,
        closedAt: new Date(at.getTime() + 86_400_000),
        answersCount: answers.length,
        answers: { create: answers.map(([u, key]) => ({ userId: u.userId, choice: [key], createdAt: at })) },
      },
    });
    q[name] = row.id;
  }

  it('sets up a group with closed questions in a past year', async () => {
    const g = await api(app, ana)
      .post('/v1/groups', { name: `Year ${tag}`, nickname: 'Ana', dailyTime: '09:00', timezone: TZ })
      .expect(201);
    groupId = g.body.id;
    await api(app, sara).post('/v1/groups/join', { inviteCode: g.body.inviteCode, nickname: 'Sara' }).expect(200);
    await api(app, mirza).post('/v1/groups/join', { inviteCode: g.body.inviteCode, nickname: 'Mirza' }).expect(200);

    const people = [member(ana, 'Ana'), member(sara, 'Sara'), member(mirza, 'Mirza')];
    // Ana + Sara pick the same three times (best pair); Sara is picked most (3) ahead of Mirza (2).
    await closed('d1', `${YEAR}-03-01`, { type: 'PICK_ONE', options: people, slotKey: 'DAILY' }, [[ana, sara.userId], [sara, sara.userId], [mirza, ana.userId]]);
    await closed('d2', `${YEAR}-03-02`, { type: 'PICK_ONE', options: people, slotKey: 'DAILY' }, [[ana, mirza.userId], [sara, mirza.userId], [mirza, sara.userId]]);
    await closed('d3', `${YEAR}-03-03`, { type: 'YES_NO', options: yesNo, slotKey: 'DAILY' }, [[ana, 'yes'], [sara, 'yes'], [mirza, 'yes']]);
    // Anonymous: everyone picks Ana — must not make her "most picked" nor show up as an outcome.
    await closed('anon', `${YEAR}-07-01`, { type: 'PICK_ONE', isAnonymous: true, options: people }, [[ana, ana.userId], [sara, ana.userId], [mirza, ana.userId]]);
    await prisma.message.createMany({
      data: [
        { groupQuestionId: q.d1!, userId: sara.userId, text: 'haha' },
        { groupQuestionId: q.d3!, userId: ana.userId, text: 'znala sam' },
      ],
    });
  });

  it('admin generates the year recap on demand (ADMIN role, audited); SUPPORT cannot', async () => {
    await admin(supportToken, { year: YEAR }).expect(403);
    await admin(ownerToken, { year: YEAR - 1 }).expect(409); // nothing in that year
    const res = await admin(ownerToken, { year: YEAR }).expect(200);
    expect(res.body).toMatchObject({ year: YEAR, periodStart: `${YEAR}-01-01`, periodEnd: `${YEAR}-12-31`, pushedTo: 3 });
    recapId = res.body.recapId;
    // Again → recomputed in place, same id; no push when asked not to.
    const again = await admin(ownerToken, { year: YEAR, notify: false }).expect(200);
    expect(again.body).toMatchObject({ recapId, pushedTo: 0 });
    expect(await prisma.auditLog.count({ where: { action: 'group.yearRecap', entityId: groupId } })).toBe(2);
    const stored = await prisma.recap.findUniqueOrThrow({ where: { id: recapId } });
    expect(stored.kind).toBe('YEAR');
    // Ids and numbers only — never nicknames.
    expect(JSON.stringify(stored.data)).not.toMatch(/Sara|Mirza|Ana/);
  });

  it('a member reads it; anonymous questions never count per person', async () => {
    const list = await api(app, sara).get(`/v1/groups/${groupId}/year-recaps`).expect(200);
    expect(list.body.items).toEqual([
      expect.objectContaining({ id: recapId, kind: 'YEAR', year: YEAR, periodStart: `${YEAR}-01-01`, periodEnd: `${YEAR}-12-31` }),
    ]);

    const { body: r } = await api(app, ana).get(`/v1/groups/${groupId}/year-recaps/${recapId}`).expect(200);
    expect(r).toMatchObject({
      id: recapId,
      groupId,
      groupName: `Year ${tag}`,
      kind: 'YEAR',
      year: YEAR,
      questions: 4,
      totalVotes: 12,
      messages: 2,
      mostPicked: { member: { userId: sara.userId, nickname: 'Sara' }, count: 3 },
      longestStreak: { days: 3 },
      busiestMonth: { month: 3, votes: 9 },
      mostOneSided: { questionId: q.d3, text: 'Question d3', totalVotes: 3, topPct: 100, marginPct: 100 },
      closestQuestion: { questionId: q.d1, topPct: 67, marginPct: 33 },
      photoWinners: [],
    });
    expect(r.mostActive.count).toBe(4);
    expect(r.mostOneSided.winners).toEqual([{ kind: 'option', label: 'Yes', emoji: '👍', members: [] }]);
    expect(r.closestQuestion.winners[0]).toMatchObject({ kind: 'member', label: 'Sara' });
    expect(r.bestPair).toMatchObject({ matches: 3, shared: 3 });
    expect(r.bestPair.members.map((m: { userId: string }) => m.userId).sort()).toEqual([ana.userId, sara.userId].sort());
    expect(JSON.stringify(r)).not.toContain(q.anon);

    // Bosnian viewer gets the bs text.
    const bs = await api(app, sara).get(`/v1/groups/${groupId}/year-recaps/${recapId}`).expect(200);
    expect(bs.body.mostOneSided.text).toBe('Pitanje d3');
    expect(bs.body.mostOneSided.winners[0].label).toBe('Da');
  });

  it('old clients: the monthly endpoints never return a year recap', async () => {
    const monthly = await api(app, ana).get(`/v1/groups/${groupId}/recaps`).expect(200);
    expect(monthly.body.items).toEqual([]);
    await api(app, ana).get(`/v1/groups/${groupId}/recaps/${recapId}`).expect(404);
    const detail = await api(app, ana).get(`/v1/groups/${groupId}`).expect(200);
    expect(detail.body.latestRecap).toBeNull();
  });

  it('non-members cannot read it', async () => {
    await api(app, outsider).get(`/v1/groups/${groupId}/year-recaps`).expect(404);
    await api(app, outsider).get(`/v1/groups/${groupId}/year-recaps/${recapId}`).expect(404);
    await api(app, ana).get(`/v1/groups/${groupId}/year-recaps/${randomUUID()}`).expect(404);
    await http().get(`/v1/groups/${groupId}/year-recaps`).expect(401);
  });

  it('the worker generates it on 1 January from 10:00 group-local for groups with ≥ 20 closed questions', async () => {
    const recaps = app.get(YearRecapService);
    const at = (iso: string) => new Date(iso);
    // 1 Jan 10:30 in Sarajevo (UTC+1), but only 4 closed questions.
    expect(await recaps.runDue(at(`${YEAR + 1}-01-01T09:30:00.000Z`), groupId)).toBe(0);
    for (let i = 0; i < 16; i++) {
      await closed(`x${i}`, `${YEAR}-09-${String(i + 1).padStart(2, '0')}`, { type: 'YES_NO', options: yesNo }, [[ana, 'yes'], [mirza, 'no']]);
    }
    expect(await recaps.runDue(at(`${YEAR + 1}-06-01T09:30:00.000Z`), groupId)).toBe(0); // not January
    expect(await recaps.runDue(at(`${YEAR + 1}-01-01T08:30:00.000Z`), groupId)).toBe(0); // 09:30 local — too early
    // The admin preview from before the due time (here: made during the year) is replaced once, in place.
    await prisma.recap.update({ where: { id: recapId }, data: { createdAt: at(`${YEAR}-06-01T12:00:00.000Z`) } });
    expect(await recaps.runDue(at(`${YEAR + 1}-01-01T09:30:00.000Z`), groupId)).toBe(1);
    expect(await recaps.runDue(at(`${YEAR + 1}-01-01T10:30:00.000Z`), groupId)).toBe(0);
    expect(await recaps.runDue(at(`${YEAR + 1}-01-03T12:00:00.000Z`), groupId)).toBe(0);

    const rows = await prisma.recap.findMany({ where: { groupId, kind: 'YEAR' } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(recapId);
    const { body: r } = await api(app, ana).get(`/v1/groups/${groupId}/year-recaps/${recapId}`).expect(200);
    expect(r).toMatchObject({ questions: 20, totalVotes: 44, busiestMonth: { month: 9, votes: 32 } });
  });

  it('a member who left: forbidden, and shown as a former member', async () => {
    await api(app, mirza).delete(`/v1/groups/${groupId}/members/${mirza.userId}`).expect(200);
    await api(app, mirza).get(`/v1/groups/${groupId}/year-recaps`).expect(403);
    await api(app, mirza).get(`/v1/groups/${groupId}/year-recaps/${recapId}`).expect(403);
    const { body: r } = await api(app, ana).get(`/v1/groups/${groupId}/year-recaps/${recapId}`).expect(200);
    const names = JSON.stringify(r);
    expect(names).not.toContain('Mirza');
  });

  describe('GET /v1/me/widget', () => {
    let dailyId: string;

    it('needs auth; a user without groups gets an empty list', async () => {
      await http().get('/v1/me/widget').expect(401);
      const res = await api(app, outsider).get('/v1/me/widget').expect(200);
      expect(res.body.groups).toEqual([]);
      expect(typeof res.body.generatedAt).toBe('string');
    });

    it('NEW without text until the question of the day is revealed', async () => {
      // The first question of the day arrived when the third member joined; make sure exactly one is open.
      const today = localDate(TZ);
      const existing = await prisma.groupQuestion.findFirst({ where: { groupId, slotKey: 'DAILY', status: { not: 'CLOSED' } } });
      const closesAt = new Date(Date.now() + 6 * 3_600_000);
      const row = existing
        ? await prisma.groupQuestion.update({
            where: { id: existing.id },
            data: { status: 'WAITING', revealedAt: null, revealedById: null, closesAt, renderedText: { en: 'Daily question', bs: 'Pitanje dana' } },
          })
        : await prisma.groupQuestion.create({
            data: {
              groupId,
              source: 'PINNED',
              slotKey: 'DAILY',
              forDate: today,
              status: 'WAITING',
              type: 'YES_NO',
              renderedText: { en: 'Daily question', bs: 'Pitanje dana' },
              options: yesNo as object[],
              closesAt,
            },
          });
      dailyId = row.id;
      await prisma.groupMember.updateMany({ where: { groupId, userId: ana.userId }, data: { streak: 4 } });

      const res = await api(app, ana).get('/v1/me/widget').expect(200);
      expect(res.body.groups).toEqual([
        { id: groupId, name: `Year ${tag}`, state: 'NEW', questionId: dailyId, questionText: null, streak: 4, closesAt: closesAt.toISOString() },
      ]);
    });

    it('revealed → text in my language; ANSWERED only for the member who voted; same streak as the group screen', async () => {
      await prisma.groupQuestion.update({
        where: { id: dailyId },
        data: { status: 'OPEN', revealedAt: new Date(), revealedById: sara.userId },
      });
      const en = await api(app, ana).get('/v1/me/widget').expect(200);
      expect(en.body.groups[0]).toMatchObject({ state: 'NEW', questionText: 'Daily question' });

      await prisma.answer.create({ data: { groupQuestionId: dailyId, userId: ana.userId, choice: ['yes'] } });
      const mine = await api(app, ana).get('/v1/me/widget').expect(200);
      expect(mine.body.groups[0]).toMatchObject({ state: 'ANSWERED', questionText: 'Daily question', streak: 4 });
      // Only the documented fields — no options, results or other members.
      expect(Object.keys(mine.body.groups[0]).sort()).toEqual(['closesAt', 'id', 'name', 'questionId', 'questionText', 'state', 'streak']);
      const detail = await api(app, ana).get(`/v1/groups/${groupId}`).expect(200);
      expect(detail.body.me.streak).toBe(mine.body.groups[0].streak);

      const hers = await api(app, sara).get('/v1/me/widget').expect(200);
      expect(hers.body.groups[0]).toMatchObject({ state: 'NEW', questionText: 'Pitanje dana' });
    });

    it('NONE once the question is closed; a member who left no longer sees the group', async () => {
      await prisma.groupQuestion.update({ where: { id: dailyId }, data: { status: 'CLOSED', closedAt: new Date() } });
      const res = await api(app, ana).get('/v1/me/widget').expect(200);
      expect(res.body.groups[0]).toMatchObject({ state: 'NONE', questionId: null, questionText: null, closesAt: null });
      const left = await api(app, mirza).get('/v1/me/widget').expect(200);
      expect(left.body.groups).toEqual([]);
    });
  });
});
