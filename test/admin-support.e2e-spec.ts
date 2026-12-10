import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { hashPassword } from '../src/admin/core/password.js';
import { api, createTestApp, signUp, type TestUser } from './helpers.js';

/** Faza 4: support tickets — app side (/v1/support) + dashboard inbox (/v1/admin/support), PLAN §4.11, §10.6. */
describe('Admin support (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let user: TestUser;
  let other: TestUser;
  let ticketId: string;
  const tag = randomUUID().slice(0, 8);
  const supportAdmin = { email: `support-${tag}@test.local`, password: 'support-password-1' };
  const contentAdmin = { email: `content-${tag}@test.local`, password: 'content-password-1' };
  let supportToken: string;
  let contentToken: string;
  const http = () => request(app.getHttpServer());
  const admin = (token = supportToken) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object) => http().post(url).set('Authorization', `Bearer ${token}`).send(body),
    patch: (url: string, body: object) => http().patch(url).set('Authorization', `Bearer ${token}`).send(body),
    delete: (url: string) => http().delete(url).set('Authorization', `Bearer ${token}`),
  });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await prisma.adminUser.create({
      data: { email: supportAdmin.email, role: 'SUPPORT', passwordHash: await hashPassword(supportAdmin.password) },
    });
    await prisma.adminUser.create({
      data: { email: contentAdmin.email, role: 'CONTENT', passwordHash: await hashPassword(contentAdmin.password) },
    });
    supportToken = (await http().post('/v1/admin/auth/login').send(supportAdmin).expect(200)).body.accessToken;
    contentToken = (await http().post('/v1/admin/auth/login').send(contentAdmin).expect(200)).body.accessToken;
    user = await signUp(app);
    other = await signUp(app);
    await api(app, user).patch('/v1/me', { displayName: `Ticket ${tag}` }).expect(200);
  });

  afterAll(async () => {
    await prisma.supportTicket.deleteMany({ where: { userId: { in: [user.userId, other.userId] } } });
    await prisma.user.deleteMany({ where: { id: { in: [user.userId, other.userId] } } });
    const rows = await prisma.adminUser.findMany({ where: { email: { in: [supportAdmin.email, contentAdmin.email] } } });
    await prisma.savedReply.deleteMany({ where: { title: { startsWith: `t-${tag}` } } });
    await prisma.auditLog.deleteMany({ where: { adminId: { in: rows.map((a) => a.id) } } });
    await prisma.adminUser.deleteMany({ where: { id: { in: rows.map((a) => a.id) } } });
    await app.close();
  });

  it('user opens a ticket; device info, app version and platform are attached', async () => {
    const res = await api(app, user)
      .post('/v1/support/tickets', {
        category: 'BUG',
        subject: `Crash ${tag}`,
        text: 'The app crashes when I open the chat',
        deviceInfo: { os: 'iOS', osVersion: '18.1', model: 'iPhone 15' },
      })
      .expect(200);
    ticketId = res.body.ticket.id;
    expect(res.body.ticket).toMatchObject({ status: 'OPEN', category: 'BUG', unreadCount: 0 });
    expect(res.body.messages).toHaveLength(1);
    const row = await prisma.supportTicket.findUniqueOrThrow({ where: { id: ticketId } });
    expect(row).toMatchObject({ platform: 'IOS', appVersion: '1.0.0', deviceInfo: { model: 'iPhone 15' } });

    await api(app, user)
      .post('/v1/support/tickets', { category: 'NOPE', subject: 'x', text: 'y' })
      .expect(400);
    // Someone else's ticket does not exist for them.
    await api(app, other).get(`/v1/support/tickets/${ticketId}`).expect(404);
  });

  it('admin sees it in the inbox (unread 1), CONTENT cannot', async () => {
    await admin(contentToken).get('/v1/admin/support/tickets').expect(403);
    const inbox = await admin().get(`/v1/admin/support/tickets?q=${tag}&status=OPEN&unassigned=true`).expect(200);
    expect(inbox.body.total).toBe(1);
    expect(inbox.body.items[0]).toMatchObject({
      id: ticketId,
      userId: user.userId,
      userDisplayName: `Ticket ${tag}`,
      platform: 'IOS',
      unreadCount: 1,
    });
    expect(inbox.body.statusCounts.OPEN).toBeGreaterThanOrEqual(1);
  });

  it('admin reads the ticket, adds an internal note and replies', async () => {
    const detail = await admin().get(`/v1/admin/support/tickets/${ticketId}`).expect(200);
    expect(detail.body.user).toMatchObject({ id: user.userId, coinBalance: expect.any(Number), purchases: null });
    expect(detail.body.deviceInfo).toMatchObject({ os: 'iOS' });
    // Opening the ticket marked the user's message as seen.
    const inbox = await admin().get(`/v1/admin/support/tickets?q=${ticketId}`).expect(200);
    expect(inbox.body.items[0].unreadCount).toBe(0);

    const note = await admin()
      .post(`/v1/admin/support/tickets/${ticketId}/messages`, { text: 'Probably the GIF bug', internal: true })
      .expect(201);
    expect(note.body).toMatchObject({ internal: true, authorType: 'ADMIN', authorEmail: supportAdmin.email });
    const reply = await admin()
      .post(`/v1/admin/support/tickets/${ticketId}/messages`, { text: 'Thanks! Fixed in the next update.' })
      .expect(201);
    expect(reply.body.internal).toBe(false);

    const after = await admin().get(`/v1/admin/support/tickets/${ticketId}`).expect(200);
    expect(after.body.ticket.status).toBe('PENDING_USER');
    expect(after.body.messages.map((m: { internal: boolean }) => m.internal)).toEqual([false, true, false]);

    const audit = await prisma.auditLog.findMany({ where: { entity: 'supportTicket', entityId: ticketId } });
    expect(audit.map((a) => a.action).sort()).toEqual(['support.note', 'support.reply']);
  });

  it('user sees the reply (no internal note) with unreadCount 1, then marks it read', async () => {
    const list = await api(app, user).get('/v1/support/tickets').expect(200);
    expect(list.body.unreadTotal).toBe(1);
    expect(list.body.items[0]).toMatchObject({ id: ticketId, status: 'PENDING_USER', unreadCount: 1 });
    expect(list.body.items[0].lastMessage.text).toBe('Thanks! Fixed in the next update.');

    const thread = await api(app, user).get(`/v1/support/tickets/${ticketId}`).expect(200);
    expect(thread.body.messages.map((m: { authorType: string }) => m.authorType)).toEqual(['USER', 'ADMIN']);
    expect(JSON.stringify(thread.body)).not.toContain('GIF bug');

    await api(app, user).post(`/v1/support/tickets/${ticketId}/read`).expect(200);
    const read = await api(app, user).get('/v1/support/tickets').expect(200);
    expect(read.body.items[0].unreadCount).toBe(0);
    expect(read.body.unreadTotal).toBe(0);
  });

  it('user reply reopens a resolved ticket; closed tickets refuse replies', async () => {
    await admin().patch(`/v1/admin/support/tickets/${ticketId}`, { status: 'RESOLVED', priority: 'HIGH' }).expect(200);
    const msg = await api(app, user).post(`/v1/support/tickets/${ticketId}/messages`, { text: 'Still broken :(' }).expect(200);
    expect(msg.body.authorType).toBe('USER');
    const reopened = await api(app, user).get(`/v1/support/tickets/${ticketId}`).expect(200);
    expect(reopened.body.ticket.status).toBe('OPEN');

    const inbox = await admin().get(`/v1/admin/support/tickets?q=${ticketId}`).expect(200);
    expect(inbox.body.items[0]).toMatchObject({ status: 'OPEN', priority: 'HIGH', unreadCount: 1 });

    await admin().patch(`/v1/admin/support/tickets/${ticketId}`, { status: 'CLOSED' }).expect(200);
    const closed = await api(app, user).post(`/v1/support/tickets/${ticketId}/messages`, { text: 'Hello?' }).expect(409);
    expect(closed.body.code).toBe('INVALID_STATE');
  });

  it('assignment validates the admin', async () => {
    const me = await admin().get('/v1/admin/me').expect(200);
    const res = await admin().patch(`/v1/admin/support/tickets/${ticketId}`, { assignedAdminId: me.body.id }).expect(200);
    expect(res.body).toMatchObject({ assignedAdminId: me.body.id, assignedAdminEmail: supportAdmin.email });
    await admin().patch(`/v1/admin/support/tickets/${ticketId}`, { assignedAdminId: randomUUID() }).expect(400);
    const mine = await admin().get(`/v1/admin/support/tickets?assignedAdminId=${me.body.id}`).expect(200);
    expect(mine.body.items.map((t: { id: string }) => t.id)).toContain(ticketId);
  });

  it('saved replies CRUD', async () => {
    const created = await admin()
      .post('/v1/admin/support/saved-replies', { title: `t-${tag} refund`, body: 'Refunds go through the store.' })
      .expect(201);
    const id = created.body.id as string;
    const updated = await admin().patch(`/v1/admin/support/saved-replies/${id}`, { body: 'Ask Apple/Google.' }).expect(200);
    expect(updated.body).toMatchObject({ title: `t-${tag} refund`, body: 'Ask Apple/Google.' });
    const list = await admin().get('/v1/admin/support/saved-replies').expect(200);
    expect(list.body.items.map((r: { id: string }) => r.id)).toContain(id);
    await admin().delete(`/v1/admin/support/saved-replies/${id}`).expect(200);
    await admin().delete(`/v1/admin/support/saved-replies/${id}`).expect(404);
  });
});
