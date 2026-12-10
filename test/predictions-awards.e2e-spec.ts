import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { hashPassword } from '../src/admin/core/password.js';
import { addDays, formatDate, localDate, zonedToUtc } from '../src/common/time.js';
import { AwardsService } from '../src/awards/awards.service.js';
import { weekStartOf } from '../src/awards/awards.stats.js';
import { PredictionsService } from '../src/questions/predictions.service.js';
import type { StoredOption } from '../src/questions/render.js';
import { api, createTestApp, signUp, type TestUser } from './helpers.js';

const TZ = 'Europe/Sarajevo';

/** Predictions (PLAN §3.9), weekly awards (§3.10) and the member card (§3.11). */
describe('Predictions, weekly awards, member card (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const tag = randomUUID().slice(0, 6);
  const owner = { email: `aw-owner-${tag}@test.local`, password: 'owner-password-1' };
  const support = { email: `aw-support-${tag}@test.local`, password: 'support-password-1' };
  let ownerToken: string;
  let supportToken: string;
  let ana: TestUser;
  let sara: TestUser;
  let mirza: TestUser;
  let outsider: TestUser;
  let groupId: string;
  let awardId: string;
  const q: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const balance = async (u: TestUser) => (await prisma.user.findUniqueOrThrow({ where: { id: u.userId } })).coinBalance;
  const getQuestion = async (u: TestUser, name: string) =>
    (await api(app, u).get(`/v1/groups/${groupId}/questions/${q[name]}`).expect(200)).body;
  const close = (names: string[]) =>
    prisma.groupQuestion.updateMany({
      where: { id: { in: names.map((n) => q[n]!) } },
      data: { status: 'CLOSED', closedAt: new Date() },
    });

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
  const answer = (u: TestUser, name: string, choice: string[], prediction?: string) =>
    api(app, u).post(`/v1/groups/${groupId}/questions/${q[name]}/answer`, { choice, ...(prediction ? { prediction } : {}) });

  it('sets up a group with open questions', async () => {
    const g = await api(app, ana)
      .post('/v1/groups', { name: `Awards ${tag}`, nickname: 'Ana', dailyTime: '09:00', timezone: TZ })
      .expect(201);
    groupId = g.body.id;
    await api(app, sara).post('/v1/groups/join', { inviteCode: g.body.inviteCode, nickname: 'Sara' }).expect(200);
    await api(app, mirza).post('/v1/groups/join', { inviteCode: g.body.inviteCode, nickname: 'Mirza' }).expect(200);
    expect(g.body.latestAwards).toBeNull();
    // Members were in the group before the questions below started (participation counts eligible members).
    await prisma.groupMember.updateMany({ where: { groupId }, data: { joinedAt: addDays(new Date(), -2) } });

    const today = localDate(TZ);
    const revealedAt = new Date(Date.now() - 3_600_000);
    const people = [member(ana, 'Ana'), member(sara, 'Sara'), member(mirza, 'Mirza')];
    const yesNo: StoredOption[] = [
      { key: 'yes', kind: 'option', emoji: '👍', label: { en: 'Yes', bs: 'Da' } },
      { key: 'no', kind: 'option', emoji: '👎', label: { en: 'No', bs: 'Ne' } },
    ];
    const create = async (
      name: string,
      data: { type: 'PICK_ONE' | 'YES_NO' | 'TEAMS'; isAnonymous?: boolean; options: StoredOption[] },
    ) => {
      const row = await prisma.groupQuestion.create({
        data: {
          groupId,
          source: 'PINNED',
          slotKey: `TEST:${name}`,
          forDate: today,
          status: 'OPEN',
          type: data.type,
          isAnonymous: data.isAnonymous ?? false,
          renderedText: { en: `Question ${name}`, bs: `Pitanje ${name}` },
          options: data.options as object[],
          revealedAt,
          openedAt: revealedAt,
        },
      });
      q[name] = row.id;
    };
    await create('q1', { type: 'PICK_ONE', options: people });
    await create('q2', { type: 'PICK_ONE', options: people });
    await create('q3', { type: 'YES_NO', options: yesNo });
    await create('anon', { type: 'PICK_ONE', isAnonymous: true, options: people });
    await create('plain', { type: 'YES_NO', options: yesNo });
    await create('teams', {
      type: 'TEAMS',
      options: [
        { key: 'a', kind: 'option', emoji: null, label: { en: 'Team A' } },
        { key: 'b', kind: 'option', emoji: null, label: { en: 'Team B' } },
        ...people,
      ],
    });
  });

  it('a vote can carry a prediction; it is validated, stored and never changeable', async () => {
    const before = await getQuestion(ana, 'q1');
    expect(before).toMatchObject({ canPredict: true, myPrediction: null, predictionCorrect: null, predictionSettled: false, predictionStats: null });

    const bad = await answer(ana, 'q1', [sara.userId], 'nobody').expect(400);
    expect(bad.body.code).toBe('INVALID_CHOICE');

    const voted = await answer(ana, 'q1', [sara.userId], sara.userId).expect(200);
    expect(voted.body).toMatchObject({ myPrediction: sara.userId, predictionCorrect: null, predictionSettled: false, predictionStats: null });
    await answer(ana, 'q1', [sara.userId], mirza.userId).expect(409);

    await answer(sara, 'q1', [mirza.userId], mirza.userId).expect(200);
    await answer(mirza, 'q1', [sara.userId], sara.userId).expect(200);
    await answer(ana, 'q2', [sara.userId], sara.userId).expect(200);
    await answer(sara, 'q2', [ana.userId], ana.userId).expect(200);
    await answer(mirza, 'q2', [sara.userId]).expect(200);
    await answer(ana, 'q3', ['yes']).expect(200);
    await answer(sara, 'q3', ['yes']).expect(200);
    await answer(mirza, 'q3', ['no']).expect(200);
    // Anonymous with 2 votes: the aggregate stays hidden → predictions are void.
    await answer(ana, 'anon', [mirza.userId], mirza.userId).expect(200);
    await answer(sara, 'anon', [mirza.userId], mirza.userId).expect(200);
    // TEAMS takes no prediction: the field is ignored, not rejected.
    const teams = await answer(ana, 'teams', [`${ana.userId}=a`, `${sara.userId}=b`, `${mirza.userId}=a`], 'a').expect(200);
    expect(teams.body).toMatchObject({ canPredict: false, myPrediction: null });

    // Sara voted without seeing Mirza's prediction; nobody sees whose prediction is whose.
    const other = await getQuestion(sara, 'q1');
    expect(other.myPrediction).toBe(mirza.userId);
    expect(JSON.stringify(other)).not.toContain('"prediction"');
  });

  it('settling a closed question scores the predictions and pays each hit once', async () => {
    const predictions = app.get(PredictionsService);
    // Still open → nothing to settle.
    expect(await predictions.settleDue(new Date(), groupId)).toBe(0);
    const start = { ana: await balance(ana), sara: await balance(sara), mirza: await balance(mirza) };

    await close(['q1', 'q2', 'q3', 'anon', 'plain', 'teams']);
    // q1, q2 and anon carry predictions; the rest is marked in bulk.
    expect(await predictions.settleDue(new Date(), groupId)).toBe(3);
    expect(await predictions.settleDue(new Date(), groupId)).toBe(0);
    const unsettled = await prisma.groupQuestion.count({ where: { groupId, status: 'CLOSED', predictionsSettledAt: null } });
    expect(unsettled).toBe(0);

    // q1: Sara won. Ana + Mirza hit, Sara missed. q2: Sara won, Ana hit, Sara missed.
    expect(await balance(ana)).toBe(start.ana + 4);
    expect(await balance(mirza)).toBe(start.mirza + 2);
    expect(await balance(sara)).toBe(start.sara);
    const ledger = await prisma.coinTransaction.findMany({
      where: { reason: 'PREDICTION', userId: { in: [ana.userId, sara.userId, mirza.userId] } },
      select: { amount: true, refType: true, idempotencyKey: true },
    });
    expect(ledger).toHaveLength(3);
    expect(ledger.every((t) => t.amount === 2 && t.refType === 'answer' && t.idempotencyKey?.startsWith('prediction:'))).toBe(true);

    expect(await getQuestion(ana, 'q1')).toMatchObject({
      myPrediction: sara.userId,
      predictionCorrect: true,
      predictionSettled: true,
      predictionStats: { total: 3, correct: 2 },
    });
    expect(await getQuestion(sara, 'q1')).toMatchObject({ predictionCorrect: false, predictionSettled: true });
    // Mirza made no prediction on q2 but sees the aggregate.
    expect(await getQuestion(mirza, 'q2')).toMatchObject({
      myPrediction: null,
      predictionCorrect: null,
      predictionStats: { total: 2, correct: 1 },
    });
  });

  it('void: a hidden anonymous aggregate scores nobody and pays nothing', async () => {
    const view = await getQuestion(ana, 'anon');
    expect(view.results).toMatchObject({ hidden: true });
    expect(view).toMatchObject({ myPrediction: mirza.userId, predictionCorrect: null, predictionSettled: true, predictionStats: null });
    const rows = await prisma.answer.findMany({ where: { groupQuestionId: q.anon }, select: { id: true, predictionCorrect: true } });
    expect(rows.map((r) => r.predictionCorrect)).toEqual([null, null]);
    const paid = await prisma.coinTransaction.count({ where: { reason: 'PREDICTION', refId: { in: rows.map((r) => r.id) } } });
    expect(paid).toBe(0);
  });

  it('chat and answer times for the awards', async () => {
    // Deterministic answer times: Mirza is the fastest on average.
    const revealedAt = (await prisma.groupQuestion.findUniqueOrThrow({ where: { id: q.q1 } })).revealedAt!;
    const offsets = new Map([
      [ana.userId, 50_000],
      [sara.userId, 60_000],
      [mirza.userId, 5_000],
    ]);
    for (const [userId, ms] of offsets) {
      await prisma.answer.updateMany({
        where: { userId, groupQuestionId: { in: Object.values(q) } },
        data: { createdAt: new Date(revealedAt.getTime() + ms) },
      });
    }
    const send = (u: TestUser, name: string, text: string) =>
      api(app, u).post(`/v1/groups/${groupId}/questions/${q[name]}/messages`, { text }).expect(201);
    await send(sara, 'q1', 'haha');
    await send(sara, 'q1', 'znala sam');
    await send(sara, 'q2', 'opet ja');
    await send(ana, 'q1', '😂');
    // Chat under an anonymous question never counts per person.
    for (let i = 0; i < 4; i++) await send(ana, 'anon', `anon ${i}`);
  });

  it('the hourly job creates the awards on Sunday evening (group-local), Monday as catch-up, once per week', async () => {
    const awards = app.get(AwardsService);
    const weekStart = weekStartOf(localDate(TZ));
    const at = (dayOffset: number, time: string) => zonedToUtc(addDays(weekStart, dayOffset), time, TZ);
    expect(await awards.runDue(at(5, '20:00'), groupId)).toBe(0); // Saturday
    expect(await awards.runDue(at(6, '17:30'), groupId)).toBe(0); // Sunday before limits.weeklyAwardsHour
    expect(await awards.runDue(at(6, '18:30'), groupId)).toBe(1);
    expect(await awards.runDue(at(6, '19:30'), groupId)).toBe(0);
    expect(await awards.runDue(at(7, '10:00'), groupId)).toBe(0); // Monday: the week already has its awards
    const [row] = await prisma.weeklyAward.findMany({ where: { groupId } });
    expect(row).toMatchObject({ weekStart, weekEnd: addDays(weekStart, 7) });

    // The worker missed Sunday evening → Monday catches up for the week that just ended.
    await prisma.weeklyAward.deleteMany({ where: { groupId } });
    expect(await awards.runDue(at(7, '10:00'), groupId)).toBe(1);
    expect(await awards.runDue(at(7, '11:00'), groupId)).toBe(0);
    expect(await awards.runDue(at(8, '19:00'), groupId)).toBe(0); // Tuesday
    await prisma.weeklyAward.deleteMany({ where: { groupId } });
  });

  it('admin generates the weekly awards for the current week (ADMIN role, audited); SUPPORT cannot', async () => {
    await http().post(`/v1/admin/groups/${groupId}/awards`).set('Authorization', `Bearer ${supportToken}`).expect(403);
    const res = await http().post(`/v1/admin/groups/${groupId}/awards`).set('Authorization', `Bearer ${ownerToken}`).expect(200);
    const weekStart = weekStartOf(localDate(TZ));
    expect(res.body).toMatchObject({ weekStart: formatDate(weekStart), weekEnd: formatDate(addDays(weekStart, 7)), pushedTo: 3 });
    awardId = res.body.awardId;
    // Again → recomputed in place, same id.
    const again = await http().post(`/v1/admin/groups/${groupId}/awards`).set('Authorization', `Bearer ${ownerToken}`).expect(200);
    expect(again.body.awardId).toBe(awardId);
    expect(await prisma.auditLog.count({ where: { action: 'group.awards', entityId: groupId } })).toBe(2);

    // An admin preview from earlier in the week does not block the real Sunday awards: recomputed once, same row.
    await prisma.weeklyAward.update({ where: { id: awardId }, data: { createdAt: weekStart } });
    const awards = app.get(AwardsService);
    const sunday = zonedToUtc(addDays(weekStart, 6), '18:30', TZ);
    expect(await awards.runDue(sunday, groupId)).toBe(1);
    expect(await awards.runDue(sunday, groupId)).toBe(0);
    const rows = await prisma.weeklyAward.findMany({ where: { groupId } });
    expect(rows.map((r) => r.id)).toEqual([awardId]);
  });

  it('members list and read the awards; names are resolved at read time', async () => {
    const list = await api(app, sara).get(`/v1/groups/${groupId}/awards`).expect(200);
    expect(list.body.items).toHaveLength(1);
    const { body: a } = await api(app, ana).get(`/v1/groups/${groupId}/awards/${awardId}`).expect(200);
    expect(a).toEqual(list.body.items[0]);
    expect(a).toMatchObject({ id: awardId, groupId, totals: { questions: 5, answers: 12, participationPct: 80 } });
    const who = { userId: expect.any(String), avatarUrl: null };
    expect(a.awards).toEqual([
      { key: 'star', member: { ...who, userId: sara.userId, nickname: 'Sara' }, value: 4 },
      { key: 'inSync', member: { ...who, userId: ana.userId, nickname: 'Ana' }, value: 3 },
      { key: 'oracle', member: { ...who, userId: ana.userId, nickname: 'Ana' }, value: 2 },
      // Ana answered the most non-anonymous questions (q1–q3 + teams).
      { key: 'alwaysThere', member: { ...who, userId: ana.userId, nickname: 'Ana' }, value: 4 },
      { key: 'chatterbox', member: { ...who, userId: sara.userId, nickname: 'Sara' }, value: 3 },
    ]);

    // Stored data holds ids only, never nicknames.
    const stored = await prisma.weeklyAward.findUniqueOrThrow({ where: { id: awardId } });
    expect(JSON.stringify(stored.data)).not.toMatch(/Sara|Mirza|Ana/);

    const detail = await api(app, mirza).get(`/v1/groups/${groupId}`).expect(200);
    expect(detail.body.latestAwards).toMatchObject({ id: awardId, weekStart: a.weekStart, weekEnd: a.weekEnd });

    await api(app, outsider).get(`/v1/groups/${groupId}/awards`).expect(404);
    await api(app, outsider).get(`/v1/groups/${groupId}/awards/${awardId}`).expect(404);
    await api(app, ana).get(`/v1/groups/${groupId}/awards/${randomUUID()}`).expect(404);
  });

  it('member card: stats, top wins and titles from closed, non-anonymous questions', async () => {
    const { body: card } = await api(app, ana).get(`/v1/groups/${groupId}/members/${sara.userId}/card`).expect(200);
    expect(card.member).toMatchObject({ userId: sara.userId, nickname: 'Sara', role: 'MEMBER' });
    expect(card.stats).toEqual({
      votesReceived: 4,
      wins: 2,
      answers: 3,
      predictionHits: 0,
      predictionTotal: 2,
      streak: 0,
      bestStreak: 0,
      // star + chatterbox of this week.
      weeklyAwards: 2,
      photoWins: 0,
    });
    expect(card.topWins).toHaveLength(2);
    expect(card.topWins.map((w: { questionId: string }) => w.questionId).sort()).toEqual([q.q1, q.q2].sort());
    expect(card.topWins[0]).toMatchObject({ percent: 67, votes: 2, forDate: formatDate(localDate(TZ)) });
    // Ana reads in English, Sara in Bosnian.
    expect(card.topWins[0].text).toMatch(/^Question q[12]$/);
    const bs = await api(app, sara).get(`/v1/groups/${groupId}/members/${sara.userId}/card`).expect(200);
    expect(bs.body.topWins[0].text).toMatch(/^Pitanje q[12]$/);
    expect(card.titles).toEqual(['star', 'chatterbox']);

    // Ana voted with the winner 3 times; 2 scored predictions are too few for "oracle".
    const mine = await api(app, ana).get(`/v1/groups/${groupId}/members/${ana.userId}/card`).expect(200);
    expect(mine.body.member.role).toBe('ADMIN');
    expect(mine.body.stats).toMatchObject({ votesReceived: 1, wins: 0, answers: 4, predictionHits: 2, predictionTotal: 2, weeklyAwards: 3 });
    expect(mine.body.titles).toEqual(['inSync', 'weeklyChamp']);
  });

  it('rivals and duos: pair awards from closed, non-anonymous questions (PLAN §3.19)', async () => {
    // Awards stored before the feature have no `pairs` → still readable, empty list.
    const before = await prisma.weeklyAward.findUniqueOrThrow({ where: { id: awardId } });
    const { pairs: _dropped, ...legacy } = before.data as Record<string, unknown>;
    await prisma.weeklyAward.update({ where: { id: awardId }, data: { data: legacy as object } });
    const old = await api(app, ana).get(`/v1/groups/${groupId}/awards/${awardId}`).expect(200);
    expect(old.body.pairs).toEqual([]);
    expect(old.body.awards).toHaveLength(5);

    // One more member question: Ana votes for Sara a third time.
    const revealedAt = new Date(Date.now() - 3_600_000);
    const row = await prisma.groupQuestion.create({
      data: {
        groupId,
        source: 'PINNED',
        slotKey: 'TEST:q4',
        forDate: localDate(TZ),
        status: 'OPEN',
        type: 'PICK_ONE',
        renderedText: { en: 'Question q4', bs: 'Pitanje q4' },
        options: [member(ana, 'Ana'), member(sara, 'Sara'), member(mirza, 'Mirza')] as object[],
        revealedAt,
        openedAt: revealedAt,
      },
    });
    q.q4 = row.id;
    await answer(ana, 'q4', [sara.userId]).expect(200);
    await answer(sara, 'q4', [mirza.userId]).expect(200);
    await answer(mirza, 'q4', [ana.userId]).expect(200);

    // Still open → q4 is not in the pair stats yet (Ana → Sara is at 2 votes: no fan).
    await http().post(`/v1/admin/groups/${groupId}/awards`).set('Authorization', `Bearer ${ownerToken}`).expect(200);
    const open = await api(app, ana).get(`/v1/groups/${groupId}/awards/${awardId}`).expect(200);
    expect(open.body.pairs.map((p: { key: string }) => p.key)).toEqual(['duo', 'rivals']);
    expect(open.body.pairs[0]).toMatchObject({ shared: 3, matches: 2, percent: 67 });

    await close(['q4']);
    const res = await http().post(`/v1/admin/groups/${groupId}/awards`).set('Authorization', `Bearer ${ownerToken}`).expect(200);
    expect(res.body.awardId).toBe(awardId);
    const { body: a } = await api(app, sara).get(`/v1/groups/${groupId}/awards/${awardId}`).expect(200);
    const who = (u: TestUser, nickname: string) => ({ userId: u.userId, nickname, avatarUrl: null });
    const sorted = (x: ReturnType<typeof who>, y: ReturnType<typeof who>) => (x.userId < y.userId ? { a: x, b: y } : { a: y, b: x });
    expect(a.pairs).toEqual([
      // Ana and Mirza chose the same on q1 and q2 (of q1–q4).
      { key: 'duo', ...sorted(who(ana, 'Ana'), who(mirza, 'Mirza')), shared: 4, matches: 2, percent: 50 },
      // Ana voted for Sara on q1, q2 and q4.
      { key: 'fan', a: who(ana, 'Ana'), b: who(sara, 'Sara'), shared: 3, matches: 3, percent: 100 },
      // Sara and Mirza never agreed. The anonymous question (where Ana and Sara did agree) counts nowhere.
      { key: 'rivals', ...sorted(who(sara, 'Sara'), who(mirza, 'Mirza')), shared: 4, matches: 0, percent: 0 },
    ]);
    const list = await api(app, mirza).get(`/v1/groups/${groupId}/awards`).expect(200);
    expect(list.body.items[0].pairs).toEqual(a.pairs);

    // Ids only in the stored JSON.
    const stored = await prisma.weeklyAward.findUniqueOrThrow({ where: { id: awardId } });
    expect((stored.data as { pairs: unknown[] }).pairs).toHaveLength(3);
    expect(JSON.stringify(stored.data)).not.toMatch(/Sara|Mirza|Ana/);
  });

  it('member card: "agrees most with" only on the own card, anonymous questions never counted', async () => {
    const mine = await api(app, ana).get(`/v1/groups/${groupId}/members/${ana.userId}/card`).expect(200);
    // q1–q4; the anonymous question (Ana and Sara both picked Mirza) would make Sara 2 of 5.
    expect(mine.body.agreesWith).toEqual([
      { member: { userId: mirza.userId, nickname: 'Mirza', avatarUrl: null }, shared: 4, matches: 2, percent: 50 },
      { member: { userId: sara.userId, nickname: 'Sara', avatarUrl: null }, shared: 4, matches: 1, percent: 25 },
    ]);
    // Someone else's card never shows who they agree with — not even to the member it would mention.
    for (const viewer of [sara, mirza]) {
      const other = await api(app, viewer).get(`/v1/groups/${groupId}/members/${ana.userId}/card`).expect(200);
      expect(other.body.agreesWith).toBeNull();
    }
    const saras = await api(app, sara).get(`/v1/groups/${groupId}/members/${sara.userId}/card`).expect(200);
    // Sara never agreed with Mirza → only Ana is listed.
    expect(saras.body.agreesWith).toEqual([
      { member: { userId: ana.userId, nickname: 'Ana', avatarUrl: null }, shared: 4, matches: 1, percent: 25 },
    ]);
  });

  it('member card: members only, current members only', async () => {
    await api(app, outsider).get(`/v1/groups/${groupId}/members/${sara.userId}/card`).expect(404);
    await api(app, ana).get(`/v1/groups/${groupId}/members/${outsider.userId}/card`).expect(404);
    await api(app, ana).get(`/v1/groups/${groupId}/members/not-a-uuid/card`).expect(400);

    // Sara leaves: no card for her any more, and her awards show a former member (nickname null).
    await api(app, sara).delete(`/v1/groups/${groupId}/members/${sara.userId}`).expect(200);
    await api(app, ana).get(`/v1/groups/${groupId}/members/${sara.userId}/card`).expect(404);
    await api(app, sara).get(`/v1/groups/${groupId}/members/${ana.userId}/card`).expect(403);
    const { body: a } = await api(app, ana).get(`/v1/groups/${groupId}/awards/${awardId}`).expect(200);
    expect(a.awards).toHaveLength(5);
    // 4 votes on q1 + q2, one more on q4.
    expect(a.awards[0]).toEqual({ key: 'star', member: { userId: sara.userId, nickname: null, avatarUrl: null }, value: 5 });
    // Pair awards keep the id of a former member, without the name; she is gone from "agrees most with".
    expect(a.pairs.find((p: { key: string }) => p.key === 'fan')).toMatchObject({
      a: { userId: ana.userId, nickname: 'Ana' },
      b: { userId: sara.userId, nickname: null, avatarUrl: null },
    });
    expect(a.awards[1].member).toMatchObject({ userId: ana.userId, nickname: 'Ana' });
    // Titles only go to current members: the star title is free until someone else has enough votes.
    const mine = await api(app, ana).get(`/v1/groups/${groupId}/members/${ana.userId}/card`).expect(200);
    expect(mine.body.titles).toEqual(['inSync', 'weeklyChamp']);
    expect(mine.body.agreesWith.map((p: { member: { userId: string } }) => p.member.userId)).toEqual([mirza.userId]);
  });
});
