import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { hashPassword } from '../src/admin/core/password.js';
import { addDays, formatDate, localDate } from '../src/common/time.js';
import { RecapService } from '../src/recaps/recap.service.js';
import type { StoredOption } from '../src/questions/render.js';
import { api, createTestApp, signUp, type TestUser } from './helpers.js';

const TZ = 'Europe/Sarajevo';

/** Faza 6: monthly recap (PLAN §3.4) — generation, anonymous exclusion, read API, admin "generate now". */
describe('Recaps (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const tag = randomUUID().slice(0, 6);
  const owner = { email: `rc-owner-${tag}@test.local`, password: 'owner-password-1' };
  const support = { email: `rc-support-${tag}@test.local`, password: 'support-password-1' };
  let ownerToken: string;
  let supportToken: string;
  let ana: TestUser;
  let sara: TestUser;
  let mirza: TestUser;
  let outsider: TestUser;
  let groupId: string;
  const q: Record<string, string> = {};

  const http = () => request(app.getHttpServer());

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

  it('sets up a group with answered questions, chat and ratings', async () => {
    const g = await api(app, ana)
      .post('/v1/groups', { name: `Recap ${tag}`, nickname: 'Ana', dailyTime: '09:00', timezone: TZ })
      .expect(201);
    groupId = g.body.id;
    await api(app, sara).post('/v1/groups/join', { inviteCode: g.body.inviteCode, nickname: 'Sara' }).expect(200);
    await api(app, mirza).post('/v1/groups/join', { inviteCode: g.body.inviteCode, nickname: 'Mirza' }).expect(200);
    expect(g.body.latestRecap).toBeNull();
    // Members joined before the questions below were revealed (participation counts eligible members).
    await prisma.groupMember.updateMany({ where: { groupId }, data: { joinedAt: addDays(new Date(), -2) } });

    const yesterday = addDays(localDate(TZ), -1);
    const revealedAt = new Date(Date.now() - 3_600_000);
    const people = [member(ana, 'Ana'), member(sara, 'Sara'), member(mirza, 'Mirza')];
    const create = async (name: string, data: { type: 'PICK_ONE' | 'YES_NO'; isAnonymous?: boolean; options: StoredOption[] }) => {
      const row = await prisma.groupQuestion.create({
        data: {
          groupId,
          source: 'PINNED',
          slotKey: `TEST:${name}`,
          forDate: yesterday,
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
    await create('q3', {
      type: 'YES_NO',
      options: [
        { key: 'yes', kind: 'option', emoji: '👍', label: { en: 'Yes', bs: 'Da' } },
        { key: 'no', kind: 'option', emoji: '👎', label: { en: 'No', bs: 'Ne' } },
      ],
    });
    // Anonymous: everyone picks Ana. Must not count for "most picked" / wins / fastest / chattiest.
    await create('anon', { type: 'PICK_ONE', isAnonymous: true, options: people });

    const answer = (u: TestUser, name: string, choice: string[]) =>
      api(app, u).post(`/v1/groups/${groupId}/questions/${q[name]}/answer`, { choice }).expect(200);
    await answer(ana, 'q1', [sara.userId]);
    await answer(sara, 'q1', [mirza.userId]);
    await answer(mirza, 'q1', [sara.userId]);
    await answer(ana, 'q2', [sara.userId]);
    await answer(sara, 'q2', [ana.userId]);
    await answer(ana, 'q3', ['yes']);
    await answer(sara, 'q3', ['no']);
    await answer(mirza, 'q3', ['yes']);
    for (const u of [ana, sara, mirza]) await answer(u, 'anon', [ana.userId]);

    // Deterministic timing: Ana answers 5 s after the reveal, Sara 60 s, Mirza 1 s (but only 2 non-anonymous answers).
    const offsets = new Map([
      [ana.userId, 5_000],
      [sara.userId, 60_000],
      [mirza.userId, 1_000],
    ]);
    for (const [userId, ms] of offsets) {
      await prisma.answer.updateMany({
        where: { userId, groupQuestionId: { in: Object.values(q) } },
        data: { createdAt: new Date(revealedAt.getTime() + ms) },
      });
    }

    await api(app, ana).post(`/v1/groups/${groupId}/questions/${q.q1}/rate`, { value: 1 }).expect(200);
    await api(app, sara).post(`/v1/groups/${groupId}/questions/${q.q1}/rate`, { value: 1 }).expect(200);
    await api(app, ana).post(`/v1/groups/${groupId}/questions/${q.q3}/rate`, { value: -1 }).expect(200);

    const send = async (u: TestUser, name: string, text: string) =>
      (await api(app, u).post(`/v1/groups/${groupId}/questions/${q[name]}/messages`, { text }).expect(201)).body.id as string;
    const m1 = await send(sara, 'q1', 'haha');
    await send(sara, 'q1', 'znala sam');
    await send(ana, 'q1', '😂');
    for (let i = 0; i < 3; i++) await send(mirza, 'anon', `anon ${i}`);
    await api(app, ana).post(`/v1/messages/${m1}/reactions`, { emoji: '🔥' }).expect(200);
    await api(app, mirza).post(`/v1/messages/${m1}/reactions`, { emoji: '🔥' }).expect(200);
    await api(app, mirza).post(`/v1/messages/${m1}/reactions`, { emoji: '😂' }).expect(200);

    await prisma.groupMember.updateMany({ where: { groupId, userId: mirza.userId }, data: { bestStreak: 7 } });
  });

  it('the hourly job creates the recap once the 30-day period has ended (idempotent)', async () => {
    const recaps = app.get(RecapService);
    expect(await recaps.runDue(new Date(), groupId)).toBe(0); // anchor = today → first period still running
    const anchor = addDays(localDate(TZ), -30);
    await prisma.group.update({ where: { id: groupId }, data: { recapAnchorDate: anchor } });
    expect(await recaps.runDue(new Date(), groupId)).toBe(1);
    expect(await recaps.runDue(new Date(), groupId)).toBe(0);

    const list = await api(app, sara).get(`/v1/groups/${groupId}/recaps`).expect(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ periodStart: formatDate(anchor), periodEnd: formatDate(localDate(TZ)) });

    const detail = await api(app, sara).get(`/v1/groups/${groupId}`).expect(200);
    expect(detail.body.latestRecap).toMatchObject({ id: list.body.items[0].id });
  });

  it('stats: anonymous questions never count per person; members resolved at read time', async () => {
    const { body: list } = await api(app, ana).get(`/v1/groups/${groupId}/recaps`).expect(200);
    const { body: r } = await api(app, ana).get(`/v1/groups/${groupId}/recaps/${list.items[0].id}`).expect(200);
    expect(r).toMatchObject({
      groupId,
      groupName: `Recap ${tag}`,
      questionsAnswered: 4,
      totalVotes: 11,
      messages: 6,
      participationPct: Math.round((11 / 12) * 100),
      mostPicked: { member: { userId: sara.userId, nickname: 'Sara' }, count: 3 },
      mostWins: { member: { userId: sara.userId, nickname: 'Sara' }, count: 2 },
      fastestVoter: { member: { userId: ana.userId, nickname: 'Ana' }, medianSeconds: 5, answers: 3 },
      longestStreak: { member: { userId: mirza.userId, nickname: 'Mirza' }, days: 7 },
      chattiest: { member: { userId: sara.userId, nickname: 'Sara' }, count: 2 },
      mostReactions: { member: { userId: sara.userId, nickname: 'Sara' }, count: 3 },
    });
    // q1 (👍 2) → anon (3 messages) → q2; anonymous winners are never returned.
    expect(r.topQuestions.map((t: { questionId: string }) => t.questionId)).toEqual([q.q1, q.anon, q.q2]);
    expect(r.topQuestions[0]).toMatchObject({ text: 'Question q1', rating: 2, totalVotes: 3 });
    expect(r.topQuestions[0].winners).toEqual([
      { kind: 'member', label: 'Sara', emoji: null, members: [{ userId: sara.userId, nickname: 'Sara', avatarUrl: null }] },
    ]);
    expect(r.topQuestions[1]).toMatchObject({ isAnonymous: true, winners: [] });

    // Stored data holds ids only, never nicknames.
    const stored = await prisma.recap.findUniqueOrThrow({ where: { id: r.id } });
    expect(JSON.stringify(stored.data)).not.toMatch(/Sara|Mirza/);

    // Bosnian viewer gets the bs text.
    const bs = await api(app, sara).get(`/v1/groups/${groupId}/recaps/${r.id}`).expect(200);
    expect(bs.body.topQuestions[0].text).toBe('Pitanje q1');
  });

  it('only members can read recaps; a member who left shows as former member', async () => {
    const { body: list } = await api(app, ana).get(`/v1/groups/${groupId}/recaps`).expect(200);
    const id = list.items[0].id;
    await api(app, outsider).get(`/v1/groups/${groupId}/recaps`).expect(404);
    await api(app, outsider).get(`/v1/groups/${groupId}/recaps/${id}`).expect(404);
    await api(app, ana).get(`/v1/groups/${groupId}/recaps/${randomUUID()}`).expect(404);

    await api(app, mirza).delete(`/v1/groups/${groupId}/members/${mirza.userId}`).expect(200);
    await api(app, mirza).get(`/v1/groups/${groupId}/recaps`).expect(403);
    const { body: r } = await api(app, ana).get(`/v1/groups/${groupId}/recaps/${id}`).expect(200);
    expect(r.longestStreak).toEqual({ member: { userId: mirza.userId, nickname: null, avatarUrl: null }, days: 7 });
  });

  it('admin can generate a recap now (ADMIN role, audited); SUPPORT cannot', async () => {
    await http()
      .post(`/v1/admin/groups/${groupId}/recap`)
      .set('Authorization', `Bearer ${supportToken}`)
      .expect(403);
    const res = await http()
      .post(`/v1/admin/groups/${groupId}/recap`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    const today = localDate(TZ);
    expect(res.body).toMatchObject({
      periodStart: formatDate(addDays(today, -29)),
      periodEnd: formatDate(addDays(today, 1)),
      pushedTo: 2,
    });
    // Again the same day → recomputed in place, same id.
    const again = await http()
      .post(`/v1/admin/groups/${groupId}/recap`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    expect(again.body.recapId).toBe(res.body.recapId);

    const list = await api(app, ana).get(`/v1/groups/${groupId}/recaps`).expect(200);
    expect(list.body.items.map((i: { id: string }) => i.id)[0]).toBe(res.body.recapId);
    expect(list.body.items).toHaveLength(2);
    const audit = await prisma.auditLog.count({ where: { action: 'group.recap', entityId: groupId } });
    expect(audit).toBe(2);
  });
});
