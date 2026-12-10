import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { api, createTestApp, signUp, type TestUser } from './helpers.js';

/** Faza 5: website endpoints (invite landing, contact / deletion form) and in-app account deletion. */
describe('Public website endpoints + account deletion (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let users: TestUser[];
  let groupId: string;
  let inviteCode: string;
  const email = `web-${randomUUID()}@test.local`;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    users = await Promise.all([signUp(app), signUp(app)]);
    const res = await api(app, users[0])
      .post('/v1/groups', { name: 'Web ekipa', nickname: 'Admir', dailyTime: '21:00', timezone: 'Europe/Sarajevo' })
      .expect(201);
    groupId = res.body.id;
    inviteCode = res.body.inviteCode;
    await api(app, users[1]).post('/v1/groups/join', { inviteCode, nickname: 'Sara' }).expect(200);
  });

  afterAll(async () => {
    await prisma.supportTicket.deleteMany({ where: { contactEmail: email } });
    await prisma.group.deleteMany({ where: { id: groupId } });
    await prisma.user.deleteMany({ where: { id: { in: users.map((u) => u.userId) } } });
    await app.close();
  });

  it('invite preview without a session: only name + member count', async () => {
    const res = await api(app).get(`/v1/public/invites/${inviteCode}`).expect(200);
    expect(res.body).toEqual({ name: 'Web ekipa', memberCount: 2, maxMembers: expect.any(Number) });
    await api(app).get('/v1/public/invites/NOPE-NOPE').expect(404);
  });

  it('website form creates a ticket that is not linked to the typed user id', async () => {
    await api(app)
      .post('/v1/public/support', { category: 'DELETE_ACCOUNT', email, text: 'Please delete my account', userId: users[1].userId })
      .expect(200);
    const ticket = await prisma.supportTicket.findFirstOrThrow({ where: { contactEmail: email }, include: { messages: true } });
    expect(ticket).toMatchObject({ userId: null, refType: 'user', refId: users[1].userId, priority: 'HIGH' });
    expect(ticket.messages[0]?.text).toBe('Please delete my account');

    // Honeypot: fake success, nothing stored.
    await api(app).post('/v1/public/support', { category: 'CONTACT', email, text: 'spam', website: 'http://x' }).expect(200);
    expect(await prisma.supportTicket.count({ where: { contactEmail: email } })).toBe(1);
    await api(app).post('/v1/public/support', { category: 'CONTACT', email: 'not-an-email', text: 'x' }).expect(400);
  });

  it('DELETE /me: leaves groups, hands over admin, signs out everywhere', async () => {
    const [admin, sara] = users;
    await api(app, admin).delete('/v1/me').expect(200);

    const group = await prisma.group.findUniqueOrThrow({ where: { id: groupId } });
    expect(group).toMatchObject({ memberCount: 1, adminId: sara.userId });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: admin.userId } });
    expect(user.deletedAt).not.toBeNull();
    await api(app, admin).get('/v1/me').expect(401);
    await api(app)
      .post('/v1/auth/refresh', { refreshToken: admin.refreshToken })
      .expect((r) => expect(r.status).toBeGreaterThanOrEqual(400));
  });
});
