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

  describe('sessions: refresh + logout', () => {
    const admin = { email: `sessions-${randomUUID()}@test.local`, password: 'sessions-password-1' };
    const me = (token: string) => http().get('/v1/admin/me').set('Authorization', `Bearer ${token}`);
    const refresh = (refreshToken: string) => http().post('/v1/admin/auth/refresh').send({ refreshToken });

    beforeAll(async () => {
      await prisma.adminUser.create({
        data: { email: admin.email, role: 'ADMIN', passwordHash: await hashPassword(admin.password) },
      });
    });

    afterAll(async () => {
      const row = await prisma.adminUser.findUnique({ where: { email: admin.email } });
      if (!row) return;
      await prisma.auditLog.deleteMany({ where: { adminId: row.id } });
      await prisma.adminUser.delete({ where: { id: row.id } });
    });

    it('login returns a refresh token; refresh rotates it and keeps the session', async () => {
      const first = (await login(admin).expect(200)).body;
      expect(first.refreshToken).toMatch(/^rt_/);
      expect(new Date(first.refreshTokenExpiresAt).getTime()).toBeGreaterThan(new Date(first.expiresAt).getTime());

      const second = (await refresh(first.refreshToken).expect(200)).body;
      expect(second.refreshToken).not.toBe(first.refreshToken);
      expect(second.admin).toMatchObject({ email: admin.email, role: 'ADMIN' });
      await me(second.accessToken).expect(200);
      // Same session: the access token from login still works after the rotation.
      await me(first.accessToken).expect(200);

      // Re-using the rotated token inside the grace window fails but does not end the session…
      expect((await refresh(first.refreshToken).expect(401)).body.code).toBe('INVALID_REFRESH_TOKEN');
      await me(second.accessToken).expect(200);

      // …after the grace window it counts as theft and ends the whole session.
      await prisma.adminRefreshToken.updateMany({
        where: { replacedBy: { not: null }, admin: { email: admin.email } },
        data: { revokedAt: new Date(Date.now() - 60_000) },
      });
      await refresh(first.refreshToken).expect(401);
      expect((await me(second.accessToken).expect(401)).body.code).toBe('SESSION_ENDED');
      await refresh(second.refreshToken).expect(401);
    });

    it('logout ends only that session, at once', async () => {
      const a = (await login(admin).expect(200)).body;
      const b = (await login(admin).expect(200)).body;
      await http().post('/v1/admin/auth/logout').send({ refreshToken: a.refreshToken }).expect(204);
      expect((await me(a.accessToken).expect(401)).body.code).toBe('SESSION_ENDED');
      await refresh(a.refreshToken).expect(401);
      await me(b.accessToken).expect(200);
      // Unknown token: no error, nothing revoked.
      await http().post('/v1/admin/auth/logout').send({ refreshToken: 'rt_unknown-token-value' }).expect(204);
      await me(b.accessToken).expect(200);
    });

    it('sign out other sessions and password change keep only the current session', async () => {
      const a = (await login(admin).expect(200)).body;
      const b = (await login(admin).expect(200)).body;
      const out = await http()
        .post('/v1/admin/me/sessions/revoke-others')
        .set('Authorization', `Bearer ${a.accessToken}`)
        .expect(200);
      expect(out.body.revoked).toBeGreaterThanOrEqual(1);
      await me(a.accessToken).expect(200);
      await me(b.accessToken).expect(401);

      const c = (await login(admin).expect(200)).body;
      await http()
        .post('/v1/admin/me/password')
        .set('Authorization', `Bearer ${a.accessToken}`)
        .send({ current: admin.password, next: 'sessions-password-2' })
        .expect(200);
      admin.password = 'sessions-password-2';
      await me(a.accessToken).expect(200);
      await me(c.accessToken).expect(401);
      await refresh(c.refreshToken).expect(401);
    });

    it('disabling or re-roling an admin ends their sessions; refresh is refused while disabled', async () => {
      const s = (await login(admin).expect(200)).body;
      const target = await prisma.adminUser.findUniqueOrThrow({ where: { email: admin.email } });
      const auth = { Authorization: `Bearer ${ownerToken}` };

      await http().patch(`/v1/admin/admins/${target.id}`).set(auth).send({ role: 'CONTENT' }).expect(200);
      await me(s.accessToken).expect(401);
      await refresh(s.refreshToken).expect(401);

      const t = (await login(admin).expect(200)).body;
      await http().patch(`/v1/admin/admins/${target.id}`).set(auth).send({ disabled: true }).expect(200);
      await me(t.accessToken).expect(401);
      await refresh(t.refreshToken).expect(401);
      await login(admin).expect(401);
    });
  });
});
