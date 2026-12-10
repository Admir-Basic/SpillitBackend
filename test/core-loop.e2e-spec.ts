import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { DispatchService } from '../src/questions/dispatch.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { addDays, nextDailyAt } from '../src/common/time.js';
import { api, createTestApp, signUp, type TestUser } from './helpers.js';

/** Faza 1 end-to-end: 3 phones create a group and play the question of the day (PLAN §15). */
describe('Core loop (e2e)', () => {
  let app: INestApplication<App>;
  let admin: TestUser;
  let sara: TestUser;
  let mirza: TestUser;
  let groupId: string;
  let inviteCode: string;
  let shortId: string;

  beforeAll(async () => {
    app = await createTestApp();
    [admin, sara, mirza] = await Promise.all([signUp(app), signUp(app), signUp(app, 'en')]);
  });

  afterAll(async () => {
    const prisma = app.get(PrismaService);
    if (groupId) await prisma.group.delete({ where: { id: groupId } });
    await prisma.user.deleteMany({ where: { id: { in: [admin, sara, mirza].map((u) => u.userId) } } });
    await app.close();
  });

  it('rejects requests without a token', async () => {
    const res = await api(app).get('/v1/me').expect(401);
    expect(res.body.code).toBe('UNAUTHORIZED');
  });

  it('rotates refresh tokens and detects reuse', async () => {
    const u = await signUp(app);
    const first = await api(app).post('/v1/auth/refresh', { refreshToken: u.refreshToken }).expect(200);
    expect(first.body.user.id).toBe(u.userId);
    // Re-using the old token revokes the whole family.
    await api(app).post('/v1/auth/refresh', { refreshToken: u.refreshToken }).expect(401);
    await api(app).post('/v1/auth/refresh', { refreshToken: first.body.refreshToken }).expect(401);
    // Same install → same account.
    const again = await api(app)
      .post('/v1/auth/anonymous', { installId: u.installId, platform: 'IOS' })
      .expect(200);
    expect(again.body.user.id).toBe(u.userId);
    await app.get(PrismaService).user.delete({ where: { id: u.userId } });
  });

  it('creates a group (inactive until 3 members)', async () => {
    const res = await api(app, admin)
      .post('/v1/groups', { name: 'Dev team 🚀', nickname: 'Admir', dailyTime: '21:00', timezone: 'Europe/Sarajevo' })
      .expect(201);
    groupId = res.body.id;
    inviteCode = res.body.inviteCode;
    shortId = res.body.shortId;
    expect(res.body).toMatchObject({ memberCount: 1, isActive: false, me: { role: 'ADMIN', nickname: 'Admir' } });
    expect(res.body.inviteUrl).toContain(inviteCode);

    const today = await api(app, admin).get(`/v1/groups/${groupId}/today`).expect(200);
    expect(today.body.slots[0]).toMatchObject({ kind: 'DAILY', state: 'LOCKED', membersNeeded: 2 });
  });

  it('joins via invite link and via group ID request', async () => {
    const preview = await api(app, sara).get(`/v1/groups/invite/${inviteCode}`).expect(200);
    expect(preview.body).toMatchObject({ name: 'Dev team 🚀', memberCount: 1, groupId: null });

    const joined = await api(app, sara).post('/v1/groups/join', { inviteCode, nickname: 'Sara' }).expect(200);
    expect(joined.body).toEqual({ status: 'JOINED', groupId });

    const requested = await api(app, mirza)
      .post('/v1/groups/join-requests', { shortId: shortId.toLowerCase(), nickname: 'Mirza' })
      .expect(200);
    expect(requested.body).toEqual({ status: 'REQUESTED', groupId: null });
    await api(app, mirza).get(`/v1/groups/${groupId}`).expect(404);

    await api(app, sara).get(`/v1/groups/${groupId}/requests`).expect(403);
    const list = await api(app, admin).get(`/v1/groups/${groupId}/requests`).expect(200);
    expect(list.body.items).toHaveLength(1);

    const accepted = await api(app, admin)
      .post(`/v1/groups/${groupId}/requests/${list.body.items[0].id}/accept`)
      .expect(200);
    expect(accepted.body).toMatchObject({ memberCount: 3, isActive: true });
  });

  it('third member activates the group: the first question of the day is waiting', async () => {
    const home = await api(app, sara).get('/v1/groups').expect(200);
    expect(home.body.items[0]).toMatchObject({ id: groupId, pendingCount: 1, isActive: true });

    const today = await api(app, sara).get(`/v1/groups/${groupId}/today`).expect(200);
    expect(today.body.isActive).toBe(true);
    expect(today.body.slots).toHaveLength(1);
    expect(today.body.slots[0]).toMatchObject({ kind: 'DAILY', state: 'READY', question: { status: 'WAITING', text: null } });
  });

  it('reveal → vote → results only after my own vote', async () => {
    const today = await api(app, sara).get(`/v1/groups/${groupId}/today`).expect(200);
    const qid: string = today.body.slots[0].question.id;

    // Voting before reveal is not allowed.
    const early = await api(app, sara).post(`/v1/groups/${groupId}/questions/${qid}/answer`, { choice: ['x'] }).expect(400);
    expect(early.body.code).toBe('QUESTION_NOT_OPEN');

    const revealed = await api(app, sara).post(`/v1/groups/${groupId}/questions/${qid}/reveal`).expect(200);
    expect(revealed.body.status).toBe('OPEN');
    expect(revealed.body.revealedBy.nickname).toBe('Sara');
    expect(revealed.body.text).toBeTruthy();
    expect(revealed.body.results).toBeNull();

    // A second reveal by someone else is a no-op.
    const again = await api(app, admin).post(`/v1/groups/${groupId}/questions/${qid}/reveal`).expect(200);
    expect(again.body.revealedBy.nickname).toBe('Sara');

    const options: { key: string }[] = revealed.body.options;
    const pick = (u: TestUser) => {
      const allowed = options.filter((o) => o.key !== u.userId);
      return revealed.body.multiSelect ? [allowed[0]!.key] : [allowed[0]!.key];
    };

    const bad = await api(app, sara).post(`/v1/groups/${groupId}/questions/${qid}/answer`, { choice: ['nope'] }).expect(400);
    expect(bad.body.code).toBe('INVALID_CHOICE');

    const voted = await api(app, sara).post(`/v1/groups/${groupId}/questions/${qid}/answer`, { choice: pick(sara) }).expect(200);
    expect(voted.body.myAnswer).toEqual(pick(sara));
    expect(voted.body.results.totalVotes).toBe(1);
    expect(voted.body.results.notAnswered).toHaveLength(2);

    await api(app, sara).post(`/v1/groups/${groupId}/questions/${qid}/answer`, { choice: pick(sara) }).expect(409);

    // Mirza hasn't voted → no results for him.
    const forMirza = await api(app, mirza).get(`/v1/groups/${groupId}/questions/${qid}`).expect(200);
    expect(forMirza.body.results).toBeNull();
    expect(forMirza.body.answersCount).toBe(1);

    const slots = await api(app, sara).get(`/v1/groups/${groupId}/today`).expect(200);
    expect(slots.body.slots[0].state).toBe('ANSWERED');
    const mirzaSlots = await api(app, mirza).get(`/v1/groups/${groupId}/today`).expect(200);
    expect(mirzaSlots.body.slots[0].state).toBe('OPEN');
  });

  it('next day: the dispatcher closes yesterday and fills the slot again', async () => {
    const dispatch = app.get(DispatchService);
    const tomorrow = addDays(nextDailyAt('Europe/Sarajevo', '21:00'), 1);
    expect(await dispatch.dispatchGroup(groupId, tomorrow)).toBe(1);
    // Idempotent.
    expect(await dispatch.dispatchGroup(groupId, tomorrow)).toBe(0);

    const history = await api(app, mirza)
      .get(`/v1/groups/${groupId}/history?to=${tomorrow.toISOString().slice(0, 10)}`)
      .expect(200);
    expect(history.body.items).toHaveLength(2);
    const closed = history.body.items.find((i: { status: string }) => i.status === 'CLOSED');
    expect(closed).toMatchObject({ answeredByMe: false });

    // Closed questions show results to everyone, voting is over.
    const detail = await api(app, mirza).get(`/v1/groups/${groupId}/questions/${closed.id}`).expect(200);
    expect(detail.body.results.totalVotes).toBe(1);
    const late = await api(app, mirza)
      .post(`/v1/groups/${groupId}/questions/${closed.id}/answer`, { choice: [detail.body.options[0].key] })
      .expect(409);
    expect(late.body.code).toBe('QUESTION_CLOSED');
  });

  it('admin rules: settings, cooldown, transfer, leave', async () => {
    await api(app, sara).patch(`/v1/groups/${groupId}`, { name: 'x' }).expect(403);
    const updated = await api(app, admin).patch(`/v1/groups/${groupId}`, { dailyTime: '20:00', name: 'Dev team' }).expect(200);
    expect(updated.body).toMatchObject({ dailyTime: '20:00', name: 'Dev team' });
    expect(updated.body.dailyTimeChangeableAt).not.toBeNull();
    const cooldown = await api(app, admin).patch(`/v1/groups/${groupId}`, { dailyTime: '19:00' }).expect(403);
    expect(cooldown.body.code).toBe('DAILY_TIME_COOLDOWN');

    const adult = await api(app, admin).patch(`/v1/groups/${groupId}`, { allowAdult: true }).expect(403);
    expect(adult.body.code).toBe('ADULT_NOT_ALLOWED');

    await api(app, sara).patch(`/v1/groups/${groupId}/members/me`, { nickname: 'Sarica', notifyDaily: false }).expect(200);

    const transferred = await api(app, admin).post(`/v1/groups/${groupId}/admin/transfer`, { userId: sara.userId }).expect(200);
    expect(transferred.body.adminId).toBe(sara.userId);

    // The new admin leaves → the role goes to the longest-standing member.
    await api(app, sara).delete(`/v1/groups/${groupId}/members/${sara.userId}`).expect(200);
    const after = await api(app, admin).get(`/v1/groups/${groupId}`).expect(200);
    expect(after.body).toMatchObject({ adminId: admin.userId, memberCount: 2, isActive: false });
    await api(app, sara).get(`/v1/groups/${groupId}`).expect(403);
  });
});
