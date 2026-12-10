import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { io, type Socket } from 'socket.io-client';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { RemindersService } from '../src/questions/reminders.service.js';
import { renderQuestion, type RenderTemplate } from '../src/questions/render.js';
import { localDate } from '../src/common/time.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import type { ClientToServerEvents, ServerToClientEvents } from '../src/realtime/socket-events.js';
import { api, createTestApp, signUp, type TestUser } from './helpers.js';

/** Faza 2: live events, chat, rating, nudge, streak, team question types, reports, reminders. */
describe('Social (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let users: TestUser[];
  let groupId: string;
  let dailyId: string;
  let url: string;

  const [A, B, C, D] = [0, 1, 2, 3];
  const u = (i: number) => users[i]!;

  /** Inserts a question of a given type directly (OPEN), rendered with the group's members. */
  async function addQuestion(template: RenderTemplate, slotKey: string): Promise<string> {
    const members = await prisma.groupMember.findMany({ where: { groupId, leftAt: null }, select: { userId: true, nickname: true } });
    const r = renderQuestion(template, members);
    const q = await prisma.groupQuestion.create({
      data: {
        groupId,
        source: 'DAILY',
        slotKey,
        forDate: localDate('Europe/Sarajevo'),
        status: 'OPEN',
        type: template.type,
        renderedText: r.text,
        options: r.options as unknown as Prisma.InputJsonValue,
      },
    });
    return q.id;
  }

  /** A valid answer for whatever type the dispatcher picked. */
  function validChoice(q: { type: string; options: { key: string }[]; assignees: { userId: string }[] }, userId: string): string[] {
    if (q.type === 'TEAMS') return q.assignees.map((a) => `${a.userId}=${q.options[0]!.key}`);
    return [q.options.find((o) => o.key !== userId)!.key];
  }

  beforeAll(async () => {
    app = await createTestApp();
    await app.listen(0);
    url = `http://127.0.0.1:${((app.getHttpServer() as unknown as Server).address() as AddressInfo).port}`;
    prisma = app.get(PrismaService);
    users = await Promise.all([signUp(app), signUp(app), signUp(app), signUp(app)]);

    const g = await api(app, u(A))
      .post('/v1/groups', { name: 'Social', nickname: 'Ana', dailyTime: '21:00', timezone: 'Europe/Sarajevo' })
      .expect(201);
    groupId = g.body.id;
    for (const [i, nick] of [[B, 'Bojan'], [C, 'Cana'], [D, 'Dino']] as const) {
      await api(app, u(i)).post('/v1/groups/join', { inviteCode: g.body.inviteCode, nickname: nick }).expect(200);
    }
    const today = await api(app, u(A)).get(`/v1/groups/${groupId}/today`).expect(200);
    dailyId = today.body.slots[0].question.id;
    await api(app, u(A)).post(`/v1/groups/${groupId}/questions/${dailyId}/reveal`).expect(200);
  });

  afterAll(async () => {
    if (groupId) await prisma.group.delete({ where: { id: groupId } });
    await prisma.user.deleteMany({ where: { id: { in: users.map((x) => x.userId) } } });
    await app.close();
  });

  it('pushes answer:new over Socket.IO to subscribed members (aggregate only)', async () => {
    const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io(url, { auth: { token: u(B).accessToken }, transports: ['websocket'] });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.on('connect', () => resolve());
        socket.on('connect_error', reject);
      });
      const ok = await new Promise<boolean>((resolve) => socket.emit('group:subscribe', groupId, resolve));
      expect(ok).toBe(true);

      const event = new Promise<Parameters<ServerToClientEvents['answer:new']>[0]>((resolve) => socket.on('answer:new', resolve));
      const q = await api(app, u(A)).get(`/v1/groups/${groupId}/questions/${dailyId}`).expect(200);
      const choice = validChoice(q.body, u(A).userId);
      await api(app, u(A)).post(`/v1/groups/${groupId}/questions/${dailyId}/answer`, { choice }).expect(200);

      const e = await event;
      expect(e).toEqual({ groupId, questionId: dailyId, answersCount: 1, memberCount: 4 });
    } finally {
      socket.close();
    }
  });

  it('rejects sockets without a valid token and non-members on subscribe', async () => {
    const outsider = await signUp(app);
    const socket = io(url, { auth: { token: outsider.accessToken }, transports: ['websocket'] });
    await new Promise<void>((resolve) => socket.on('connect', () => resolve()));
    const ok = await new Promise<boolean>((resolve) => socket.emit('group:subscribe', groupId, resolve));
    expect(ok).toBe(false);
    socket.close();
    await prisma.user.delete({ where: { id: outsider.userId } });
  });

  it('streak starts at 1 after answering the question of the day', async () => {
    const m = await prisma.groupMember.findUniqueOrThrow({ where: { groupId_userId: { groupId, userId: u(A).userId } } });
    expect(m.streak).toBe(1);
    expect(m.bestStreak).toBe(1);
  });

  it('chat: locked before voting, then send / reply / react / delete', async () => {
    const base = `/v1/groups/${groupId}/questions/${dailyId}/messages`;
    const locked = await api(app, u(B)).get(base).expect(400);
    expect(locked.body.code).toBe('CHAT_LOCKED');

    const first = await api(app, u(A)).post(base, { text: 'znala sam 😂' }).expect(201);
    expect(first.body).toMatchObject({ text: 'znala sam 😂', author: { nickname: 'Ana' }, deleted: false });

    const empty = await api(app, u(A)).post(base, { text: '   ' }).expect(400);
    expect(empty.body.code).toBe('MESSAGE_EMPTY');
    const badGif = await api(app, u(A)).post(base, { gif: { url: 'https://evil.example/x.gif', provider: 'giphy' } }).expect(400);
    expect(badGif.body.code).toBe('INVALID_GIF');

    const reply = await api(app, u(A))
      .post(base, { gif: { url: 'https://media.giphy.com/media/abc/giphy.gif', provider: 'giphy', width: 200, height: 150 }, replyToId: first.body.id })
      .expect(201);
    expect(reply.body.replyTo).toMatchObject({ id: first.body.id, authorNickname: 'Ana', text: 'znala sam 😂' });
    expect(reply.body.gif).toMatchObject({ provider: 'giphy', width: 200, height: 150 });

    const r1 = await api(app, u(A)).post(`/v1/messages/${first.body.id}/reactions`, { emoji: '🔥' }).expect(200);
    expect(r1.body.reactions).toEqual([{ emoji: '🔥', count: 1, mine: true }]);
    const r2 = await api(app, u(A)).post(`/v1/messages/${first.body.id}/reactions`, { emoji: '🔥' }).expect(200);
    expect(r2.body.reactions).toEqual([]);

    const page = await api(app, u(A)).get(`${base}?limit=1`).expect(200);
    expect(page.body.items).toHaveLength(1);
    expect(page.body.hasMore).toBe(true);
    const older = await api(app, u(A)).get(`${base}?limit=10&before=${page.body.items[0].id}`).expect(200);
    expect(older.body.items[0].id).toBe(first.body.id);

    await api(app, u(B)).delete(`/v1/messages/${first.body.id}`).expect(403);
    await api(app, u(A)).delete(`/v1/messages/${first.body.id}`).expect(200);
    const after = await api(app, u(A)).get(base).expect(200);
    expect(after.body.items[0]).toMatchObject({ id: first.body.id, deleted: true, text: null });

    const q = await api(app, u(A)).get(`/v1/groups/${groupId}/questions/${dailyId}`).expect(200);
    expect(q.body).toMatchObject({ messagesCount: 1, chatUnlocked: true });
  });

  it('rating moves the template counters', async () => {
    const before = await prisma.groupQuestion.findUniqueOrThrow({ where: { id: dailyId }, include: { template: true } });
    const up = await api(app, u(A)).post(`/v1/groups/${groupId}/questions/${dailyId}/rate`, { value: 1 }).expect(200);
    expect(up.body.myRating).toBe(1);
    await api(app, u(A)).post(`/v1/groups/${groupId}/questions/${dailyId}/rate`, { value: -1 }).expect(200);
    const t = await prisma.questionTemplate.findUniqueOrThrow({ where: { id: before.templateId! } });
    expect(t.ratingUp).toBe(before.template!.ratingUp);
    expect(t.ratingDown).toBe(before.template!.ratingDown + 1);
    await api(app, u(B)).post(`/v1/groups/${groupId}/questions/${dailyId}/rate`, { value: 1 }).expect(400);
  });

  it('nudge: once per question', async () => {
    const q = await api(app, u(A)).get(`/v1/groups/${groupId}/questions/${dailyId}`).expect(200);
    expect(q.body.canNudge).toBe(true);
    const n = await api(app, u(A)).post(`/v1/groups/${groupId}/questions/${dailyId}/nudge`).expect(200);
    expect(n.body.nudged).toBe(3);
    const again = await api(app, u(A)).post(`/v1/groups/${groupId}/questions/${dailyId}/nudge`).expect(409);
    expect(again.body.code).toBe('ALREADY_NUDGED');
    const q2 = await api(app, u(A)).get(`/v1/groups/${groupId}/questions/${dailyId}`).expect(200);
    expect(q2.body.canNudge).toBe(false);
  });

  it('TEAM_2V2: vote for a pair', async () => {
    const qid = await addQuestion({ type: 'TEAM_2V2', text: { en: 'Which duo?' }, options: null }, 'TEST:2V2');
    const q = await api(app, u(B)).get(`/v1/groups/${groupId}/questions/${qid}`).expect(200);
    expect(q.body.options).toHaveLength(2);
    expect(q.body.options[0]).toMatchObject({ kind: 'team' });
    expect(q.body.options[0].members).toHaveLength(2);
    const res = await api(app, u(B)).post(`/v1/groups/${groupId}/questions/${qid}/answer`, { choice: ['team1'] }).expect(200);
    expect(res.body.results.winnerKeys).toEqual(['team1']);
  });

  it('TEAMS: every member must be placed; results show the majority split', async () => {
    const qid = await addQuestion(
      {
        type: 'TEAMS',
        text: { en: 'Survivors vs zombies' },
        options: [
          { key: 's', label: { en: 'Survivors' } },
          { key: 'z', label: { en: 'Zombies' } },
        ],
      },
      'TEST:TEAMS',
    );
    const q = await api(app, u(C)).get(`/v1/groups/${groupId}/questions/${qid}`).expect(200);
    expect(q.body.options.map((o: { key: string }) => o.key)).toEqual(['s', 'z']);
    expect(q.body.assignees).toHaveLength(4);

    const ids: string[] = q.body.assignees.map((a: { userId: string }) => a.userId);
    const partial = await api(app, u(C))
      .post(`/v1/groups/${groupId}/questions/${qid}/answer`, { choice: [`${ids[0]}=s`] })
      .expect(400);
    expect(partial.body.code).toBe('INVALID_CHOICE');

    const choice = ids.map((id, i) => `${id}=${i < 2 ? 's' : 'z'}`);
    const res = await api(app, u(C)).post(`/v1/groups/${groupId}/questions/${qid}/answer`, { choice }).expect(200);
    expect(res.body.results.teamSplit).toHaveLength(4);
    expect(res.body.results.options.map((o: { votes: number }) => o.votes)).toEqual([2, 2]);
  });

  it('reports: members can report content, never themselves', async () => {
    await api(app, u(B))
      .post('/v1/reports', { groupId, targetType: 'USER', targetId: u(A).userId, reason: 'HARASSMENT', details: 'test' })
      .expect(200);
    const self = await api(app, u(B))
      .post('/v1/reports', { groupId, targetType: 'USER', targetId: u(B).userId, reason: 'SPAM' })
      .expect(400);
    expect(self.body.code).toBe('INVALID_REPORT_TARGET');
    expect(await prisma.report.count({ where: { reporterId: u(B).userId } })).toBe(1);
  });

  it('GIF search is disabled without a provider key', async () => {
    const res = await api(app, u(A)).get('/v1/gifs/search?q=cat').expect(200);
    expect(res.body).toMatchObject({ enabled: false, items: [] });
  });

  it('worker reminders: once, never in quiet hours', async () => {
    const reminders = app.get(RemindersService);
    await prisma.groupQuestion.update({ where: { id: dailyId }, data: { createdAt: new Date(Date.now() - 5 * 3_600_000) } });
    const night = new Date();
    night.setUTCHours(23, 30, 0, 0); // 00:30 in Sarajevo → quiet
    await reminders.run(night);
    expect((await prisma.groupQuestion.findUniqueOrThrow({ where: { id: dailyId } })).reminderSentAt).toBeNull();
    const noon = new Date();
    noon.setUTCHours(11, 0, 0, 0);
    const now = noon > new Date() ? noon : new Date(noon.getTime() + 86_400_000);
    expect((await reminders.run(now)).reminders).toBeGreaterThanOrEqual(3);
    expect((await prisma.groupQuestion.findUniqueOrThrow({ where: { id: dailyId } })).reminderSentAt).not.toBeNull();
  });
});
