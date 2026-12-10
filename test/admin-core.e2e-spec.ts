import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { hashPassword } from '../src/admin/core/password.js';
import { totpNow } from '../src/admin/core/totp.js';
import { createTestApp, signUp } from './helpers.js';

/** Faza 4: admin auth (password + TOTP), roles, audit log (PLAN §10). */
describe('Admin core (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const owner = { email: `owner-${randomUUID()}@test.local`, password: 'owner-password-1' };
  const support = { email: `support-${randomUUID()}@test.local`, password: 'support-password-1' };
  let ownerToken: string;
  const http = () => request(app.getHttpServer());
  const login = (body: object) => http().post('/v1/admin/auth/login').send(body);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await prisma.adminUser.create({
      data: { email: owner.email, role: 'OWNER', passwordHash: await hashPassword(owner.password) },
    });
  });

  afterAll(async () => {
    const admins = await prisma.adminUser.findMany({ where: { email: { in: [owner.email, support.email] } } });
    await prisma.auditLog.deleteMany({ where: { adminId: { in: admins.map((a) => a.id) } } });
    await prisma.adminUser.deleteMany({ where: { id: { in: admins.map((a) => a.id) } } });
    await app.close();
  });

  it('logs in with email + password; wrong password is rejected', async () => {
    expect((await login({ ...owner, password: 'nope-nope-nope' }).expect(401)).body.code).toBe('INVALID_CREDENTIALS');
    const res = await login(owner).expect(200);
    expect(res.body.admin).toMatchObject({ email: owner.email, role: 'OWNER', totpEnabled: false });
    ownerToken = res.body.accessToken;
    await http().get('/v1/admin/me').set('Authorization', `Bearer ${ownerToken}`).expect(200);
  });

  it('app tokens never reach admin routes', async () => {
    const user = await signUp(app);
    await http().get('/v1/admin/me').set('Authorization', `Bearer ${user.accessToken}`).expect(401);
    await http().get('/v1/admin/me').expect(401);
    await prisma.user.delete({ where: { id: user.userId } });
  });

  it('2FA: setup → enable → login needs the code', async () => {
    const auth = { Authorization: `Bearer ${ownerToken}` };
    const setup = await http().post('/v1/admin/me/totp/setup').set(auth).expect(200);
    expect(setup.body.otpauthUrl).toContain('otpauth://totp/');
    await http().post('/v1/admin/me/totp/enable').set(auth).send({ code: '000000' }).expect(400);
    const on = await http().post('/v1/admin/me/totp/enable').set(auth).send({ code: totpNow(setup.body.secret) }).expect(200);
    expect(on.body.totpEnabled).toBe(true);

    expect((await login(owner).expect(401)).body.code).toBe('TOTP_REQUIRED');
    expect((await login({ ...owner, totp: '123456' }).expect(401)).body.code).toBe('TOTP_INVALID');
    const ok = await login({ ...owner, totp: totpNow(setup.body.secret) }).expect(200);
    ownerToken = ok.body.accessToken;
  });

  it('roles: OWNER creates a SUPPORT admin, who cannot manage admins; every write is audited', async () => {
    const auth = { Authorization: `Bearer ${ownerToken}` };
    await http().post('/v1/admin/admins').set(auth).send({ ...support, role: 'SUPPORT' }).expect(201);
    const supportToken = (await login(support).expect(200)).body.accessToken as string;
    const supportAuth = { Authorization: `Bearer ${supportToken}` };
    // SUPPORT may read the admin list (ticket assignment) but never manage accounts.
    await http().get('/v1/admin/admins').set(supportAuth).expect(200);
    const denied = await http()
      .post('/v1/admin/admins')
      .set(supportAuth)
      .send({ email: `x-${randomUUID()}@test.local`, role: 'OWNER', password: 'escalate-me-1' })
      .expect(403);
    expect(denied.body.code).toBe('FORBIDDEN_ROLE');

    const logs = await http().get('/v1/admin/audit-logs?entity=admin').set(auth).expect(200);
    expect(logs.body.items.map((l: { action: string }) => l.action)).toEqual(
      expect.arrayContaining(['admin.create', 'totp.enable', 'login']),
    );
  });
});
