import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { vi } from 'vitest';
import { AppConfigService } from '../src/app-config/app-config.service.js';
import { DispatchService } from '../src/questions/dispatch.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { addDays, localDate, zonedToUtc } from '../src/common/time.js';
import { api, createTestApp, signUp, type TestUser } from './helpers.js';

const TZ = 'Europe/Sarajevo';

/** Group schedule: WEEKDAYS groups get nothing on Sat/Sun; the base pack runs out after `dailyPackQuestions`. */
describe('Question schedule (e2e)', () => {
  let app: INestApplication<App>;
  let users: TestUser[];
  let groupId: string;

  beforeAll(async () => {
    app = await createTestApp();
    users = await Promise.all([signUp(app), signUp(app), signUp(app)]);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    const prisma = app.get(PrismaService);
    if (groupId) await prisma.group.delete({ where: { id: groupId } });
    await prisma.user.deleteMany({ where: { id: { in: users.map((u) => u.userId) } } });
    await app.close();
  });

  /** 09:01 local on `date`, just after the group's dailyTime. */
  const at = (date: Date) => zonedToUtc(date, '09:01', TZ);
  const firstAfter = (from: Date, dow: number) => {
    let d = addDays(from, 1);
    while (d.getUTCDay() !== dow) d = addDays(d, 1);
    return d;
  };

  it('creates a WEEKDAYS group; the first question still arrives right away', async () => {
    const [admin, sara, mirza] = users;
    const res = await api(app, admin)
      .post('/v1/groups', { name: 'Kolege', nickname: 'Admir', dailyTime: '09:00', timezone: TZ, questionDays: 'WEEKDAYS' })
      .expect(201);
    groupId = res.body.id;
    expect(res.body.questionDays).toBe('WEEKDAYS');
    await api(app, sara).post('/v1/groups/join', { inviteCode: res.body.inviteCode, nickname: 'Sara' }).expect(200);
    await api(app, mirza).post('/v1/groups/join', { inviteCode: res.body.inviteCode, nickname: 'Mirza' }).expect(200);

    const today = await api(app, sara).get(`/v1/groups/${groupId}/today`).expect(200);
    expect(today.body).toMatchObject({ questionDays: 'WEEKDAYS', dailyPack: { used: 1, total: 60 } });
    expect(today.body.slots[0]).toMatchObject({ kind: 'DAILY', state: 'READY' });
    // Never "next question on Saturday/Sunday".
    expect([0, 6]).not.toContain(localDate(TZ, new Date(today.body.nextAt)).getUTCDay());
  });

  it('skips the weekend: Friday’s question stays open until Monday', async () => {
    const dispatch = app.get(DispatchService);
    const prisma = app.get(PrismaService);
    const friday = firstAfter(localDate(TZ), 5);
    expect(await dispatch.dispatchGroup(groupId, at(friday))).toBe(1);

    const fridayQ = await prisma.groupQuestion.findFirstOrThrow({ where: { groupId, forDate: friday } });
    const monday = addDays(friday, 3);
    expect(fridayQ.closesAt?.toISOString()).toBe(zonedToUtc(monday, '09:00', TZ).toISOString());

    expect(await dispatch.dispatchGroup(groupId, at(addDays(friday, 1)))).toBe(0);
    expect(await dispatch.dispatchGroup(groupId, at(addDays(friday, 2)))).toBe(0);
    expect((await prisma.groupQuestion.findUniqueOrThrow({ where: { id: fridayQ.id } })).status).not.toBe('CLOSED');

    expect(await dispatch.dispatchGroup(groupId, at(monday))).toBe(1);
    expect((await prisma.groupQuestion.findUniqueOrThrow({ where: { id: fridayQ.id } })).status).toBe('CLOSED');
  });

  it('the base pack runs out after dailyPackQuestions questions of the day', async () => {
    const config = app.get(AppConfigService);
    const real = await config.getPublicConfig();
    vi.spyOn(config, 'getPublicConfig').mockResolvedValue({ ...real, limits: { ...real.limits, dailyPackQuestions: 3 } });

    const dispatch = app.get(DispatchService);
    const prisma = app.get(PrismaService);
    const last = await prisma.groupQuestion.findFirstOrThrow({ where: { groupId }, orderBy: { forDate: 'desc' } });
    const tuesday = addDays(last.forDate, 1);
    expect(await dispatch.dispatchGroup(groupId, at(tuesday))).toBe(0);
    // …but yesterday's question still closed.
    expect((await prisma.groupQuestion.findUniqueOrThrow({ where: { id: last.id } })).status).toBe('CLOSED');

    const today = await api(app, users[1]).get(`/v1/groups/${groupId}/today`).expect(200);
    expect(today.body.dailyPack).toEqual({ used: 3, total: 3 });
    expect(today.body.slots[0]).toMatchObject({ kind: 'DAILY', state: 'EXHAUSTED', question: null, nextAt: null });
  });

  it('admin can switch to EVERY_DAY at any time', async () => {
    const res = await api(app, users[0]).patch(`/v1/groups/${groupId}`, { questionDays: 'EVERY_DAY' }).expect(200);
    expect(res.body.questionDays).toBe('EVERY_DAY');
    await api(app, users[1]).patch(`/v1/groups/${groupId}`, { questionDays: 'WEEKDAYS' }).expect(403);
  });
});
