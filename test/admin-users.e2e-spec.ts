import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { hashPassword } from '../src/admin/core/password.js';
import { buildOpenApiDocument } from '../src/openapi.js';
import { api, createTestApp, signUp, type TestUser } from './helpers.js';

const TZ = 'Europe/Sarajevo';

/** Faza 4: admin users, groups, moderation, promo codes (PLAN §10.2, §10.3, §10.7, §10.8). */
describe('Admin users / groups / moderation / promo (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const tag = randomUUID().slice(0, 6);
  const owner = { email: `au-owner-${tag}@test.local`, password: 'owner-password-1' };
  const support = { email: `au-support-${tag}@test.local`, password: 'support-password-1' };
  let ownerToken: string;
  let supportToken: string;
  let ana: TestUser;
  let sara: TestUser;
  let mirza: TestUser;
  let extra: TestUser;
  let groupId: string;
  let group2Id: string;
  const promoIds: string[] = [];

  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body?: object) => http().post(url).set('Authorization', `Bearer ${token}`).send(body ?? {}),
    patch: (url: string, body?: object) => http().patch(url).set('Authorization', `Bearer ${token}`).send(body ?? {}),
    delete: (url: string) => http().delete(url).set('Authorization', `Bearer ${token}`),
  });
  const ownerApi = () => as(ownerToken);
  const supportApi = () => as(supportToken);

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

    [ana, sara, mirza, extra] = await Promise.all([signUp(app), signUp(app), signUp(app), signUp(app)]);
    const g = await api(app, ana)
      .post('/v1/groups', { name: `Admin test ${tag}`, nickname: `Ana${tag}`, dailyTime: '09:00', timezone: TZ })
      .expect(201);
    groupId = g.body.id;
    await api(app, sara).post('/v1/groups/join', { inviteCode: g.body.inviteCode, nickname: 'Sara' }).expect(200);
    await api(app, mirza).post('/v1/groups/join', { inviteCode: g.body.inviteCode, nickname: 'Mirza' }).expect(200);

    // Second group where `extra` is the admin — deleting `extra` must hand the role to Sara.
    const g2 = await api(app, extra)
      .post('/v1/groups', { name: `Admin test 2 ${tag}`, nickname: 'Extra', dailyTime: '09:00', timezone: TZ })
      .expect(201);
    group2Id = g2.body.id;
    await api(app, sara).post('/v1/groups/join', { inviteCode: g2.body.inviteCode, nickname: 'Sara' }).expect(200);
  });

  afterAll(async () => {
    await prisma.group.deleteMany({ where: { id: { in: [groupId, group2Id].filter(Boolean) } } });
    await prisma.promoCode.deleteMany({ where: { id: { in: promoIds } } });
    await prisma.user.deleteMany({ where: { id: { in: [ana, sara, mirza, extra].filter(Boolean).map((u) => u.userId) } } });
    const admins = await prisma.adminUser.findMany({ where: { email: { in: [owner.email, support.email] } } });
    await prisma.auditLog.deleteMany({ where: { adminId: { in: admins.map((a) => a.id) } } });
    await prisma.adminUser.deleteMany({ where: { id: { in: admins.map((a) => a.id) } } });
    await app.close();
  });

  it('OpenAPI has the admin operations', () => {
    const doc = buildOpenApiDocument(app);
    const ids = Object.values(doc.paths).flatMap((p) => Object.values(p as Record<string, { operationId?: string }>).map((o) => o.operationId));
    expect(ids).toEqual(
      expect.arrayContaining([
        'adminListUsers',
        'adminGetUser',
        'adminAdjustUserCoins',
        'adminBanUser',
        'adminListGroups',
        'adminGrantGroupPack',
        'adminListReports',
        'adminResolveReport',
        'adminListWorstQuestions',
        'adminCreatePromoCode',
        'adminListPromoRedemptions',
      ]),
    );
  });

  it('lists and searches users (id, group nickname), with filters', async () => {
    const byNick = await ownerApi().get(`/v1/admin/users?q=Ana${tag}`).expect(200);
    expect(byNick.body.total).toBe(1);
    expect(byNick.body.items[0]).toMatchObject({
      id: ana.userId,
      nicknames: [`Ana${tag}`],
      platforms: ['IOS'],
      groupsCount: 1,
      status: 'active',
      totalSpentUsd: 0,
    });
    const byId = await ownerApi().get(`/v1/admin/users?q=${sara.userId}`).expect(200);
    expect(byId.body.items.map((u: { id: string }) => u.id)).toEqual([sara.userId]);
    expect(byId.body.items[0].groupsCount).toBe(2);

    const page = await ownerApi().get('/v1/admin/users?page=1&pageSize=2&sort=lastSeenAt&status=active&platform=IOS').expect(200);
    expect(page.body).toMatchObject({ page: 1, pageSize: 2 });
    expect(page.body.items.length).toBeLessThanOrEqual(2);
    await ownerApi().get('/v1/admin/users?status=nope').expect(400);
  });

  it('SUPPORT sees users but no money (totalSpentUsd / purchases null); OWNER does', async () => {
    const list = await supportApi().get(`/v1/admin/users?q=${ana.userId}`).expect(200);
    expect(list.body.items[0].totalSpentUsd).toBeNull();
    const detail = await supportApi().get(`/v1/admin/users/${ana.userId}`).expect(200);
    expect(detail.body.purchases).toBeNull();
    expect(detail.body.totalSpentUsd).toBeNull();
    expect(detail.body.devices[0]).not.toHaveProperty('pushToken');

    const full = await ownerApi().get(`/v1/admin/users/${ana.userId}`).expect(200);
    expect(full.body.purchases).toEqual([]);
    expect(full.body.totalSpentUsd).toBe(0);
    expect(full.body.groups[0]).toMatchObject({ id: groupId, nickname: `Ana${tag}`, role: 'ADMIN' });
  });

  it('coins: adjust once per idempotency key, audited; no negative balance unless allowed', async () => {
    const key = randomUUID();
    const r1 = await supportApi().post(`/v1/admin/users/${mirza.userId}/coins`, { amount: 500, reason: 'Compensation', idempotencyKey: key }).expect(200);
    expect(r1.body).toMatchObject({ balance: 500, delta: 500, applied: true });
    const r2 = await supportApi().post(`/v1/admin/users/${mirza.userId}/coins`, { amount: 500, reason: 'Compensation', idempotencyKey: key }).expect(200);
    expect(r2.body).toMatchObject({ balance: 500, applied: false });

    const audit = await prisma.auditLog.findMany({ where: { action: 'coins.adjust', entityId: mirza.userId } });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.diff).toMatchObject({ amount: 500, reason: 'Compensation', balanceAfter: 500 });

    const tooMuch = await ownerApi()
      .post(`/v1/admin/users/${mirza.userId}/coins`, { amount: -600, reason: 'Fraud', idempotencyKey: randomUUID() })
      .expect(409);
    expect(tooMuch.body.code).toBe('INSUFFICIENT_COINS');
    const neg = await ownerApi()
      .post(`/v1/admin/users/${mirza.userId}/coins`, { amount: -600, reason: 'Fraud', idempotencyKey: randomUUID(), allowNegative: true })
      .expect(200);
    expect(neg.body.balance).toBe(-100);
    const ledger = (await ownerApi().get(`/v1/admin/users/${mirza.userId}`).expect(200)).body.coinLedger;
    expect(ledger.map((t: { reason: string }) => t.reason)).toEqual(['ADMIN_ADJUSTMENT', 'ADMIN_ADJUSTMENT']);
  });

  it('premium: grant (source ADMIN) and revoke', async () => {
    const on = await ownerApi().post(`/v1/admin/users/${mirza.userId}/premium`, { grant: true }).expect(200);
    expect(on.body.profile).toMatchObject({ isPremium: true, premiumSource: 'ADMIN' });
    const off = await ownerApi().post(`/v1/admin/users/${mirza.userId}/premium`, { grant: false }).expect(200);
    expect(off.body.profile).toMatchObject({ isPremium: false, premiumSource: null });
  });

  it('ban → app login with the same installId is 403 USER_BANNED, sessions revoked → unban', async () => {
    const login = () =>
      http()
        .post('/v1/auth/anonymous')
        .send({ installId: mirza.installId, platform: 'IOS', locale: 'bs', timezone: TZ, appVersion: '1.0.0' });

    const banned = await supportApi().post(`/v1/admin/users/${mirza.userId}/ban`, { reason: 'Harassment' }).expect(200);
    expect(banned.body.profile.status).toBe('banned');
    expect((await login().expect(403)).body.code).toBe('USER_BANNED');
    await http().post('/v1/auth/refresh').send({ refreshToken: mirza.refreshToken }).expect(401);
    expect((await supportApi().post(`/v1/admin/users/${mirza.userId}/ban`, { reason: 'again' }).expect(409)).body.code).toBe('INVALID_STATE');
    const filtered = await ownerApi().get(`/v1/admin/users?status=banned&q=${mirza.userId}`).expect(200);
    expect(filtered.body.total).toBe(1);

    await supportApi().post(`/v1/admin/users/${mirza.userId}/unban`).expect(200);
    const back = await login().expect(200);
    expect(back.body.user.id).toBe(mirza.userId);
    mirza = { ...mirza, accessToken: back.body.accessToken, refreshToken: back.body.refreshToken };
    const actions = (await prisma.auditLog.findMany({ where: { entityId: mirza.userId } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['user.ban', 'user.unban', 'user.premium.grant']));
  });

  it('push to one user is queued and audited', async () => {
    await ownerApi().post(`/v1/admin/users/${sara.userId}/push`, { title: 'Hej', body: 'Nova pitanja!' }).expect(200);
    expect(await prisma.auditLog.count({ where: { action: 'user.push', entityId: sara.userId } })).toBe(1);
  });

  it('delete user: anonymised, leaves groups, admin role handed over', async () => {
    const res = await ownerApi().delete(`/v1/admin/users/${extra.userId}`).expect(200);
    expect(res.body.profile).toMatchObject({ status: 'deleted', displayName: null });
    const g2 = await prisma.group.findUniqueOrThrow({ where: { id: group2Id } });
    expect(g2).toMatchObject({ adminId: sara.userId, memberCount: 1, deletedAt: null });
    const saraMember = await prisma.groupMember.findUniqueOrThrow({ where: { groupId_userId: { groupId: group2Id, userId: sara.userId } } });
    expect(saraMember.role).toBe('ADMIN');
    await http().post('/v1/auth/refresh').send({ refreshToken: extra.refreshToken }).expect(401);
  });

  it('groups: list / search / detail', async () => {
    const list = await supportApi().get(`/v1/admin/groups?q=${encodeURIComponent(`Admin test ${tag}`)}&sort=memberCount`).expect(200);
    const row = list.body.items.find((g: { id: string }) => g.id === groupId);
    expect(row).toMatchObject({ memberCount: 3, admin: { id: ana.userId, nickname: `Ana${tag}` }, status: 'active', packsBought: 0 });
    const byNick = await supportApi().get(`/v1/admin/groups?q=Ana${tag}`).expect(200);
    expect(byNick.body.items.map((g: { id: string }) => g.id)).toEqual([groupId]);

    const detail = await supportApi().get(`/v1/admin/groups/${groupId}`).expect(200);
    expect(detail.body.members).toHaveLength(3);
    expect(detail.body.questions.length).toBeGreaterThan(0);
  });

  it('grants a free pack; the free starter again only via admin', async () => {
    const r = await ownerApi().post(`/v1/admin/groups/${groupId}/packs`, { packSlug: 'starter' }).expect(200);
    expect(r.body).toMatchObject({ packSlug: 'starter' });
    expect(r.body.firstQuestionId).toBeTruthy();
    const gp = await prisma.groupPack.findUniqueOrThrow({ where: { id: r.body.groupPackId } });
    expect(gp.paidWith).toBe('FREE');
    expect((await ownerApi().post(`/v1/admin/groups/${groupId}/packs`, { packSlug: 'starter' }).expect(409)).body.code).toBe('PACK_ACTIVE');

    // Starter used up: the app refuses it (claimed once), an admin may give it again.
    await prisma.groupPack.update({ where: { id: gp.id }, data: { remainingQuestions: 0 } });
    const app409 = await api(app, ana).post(`/v1/groups/${groupId}/packs/starter/unlock`, { idempotencyKey: randomUUID() }).expect(409);
    expect(app409.body.code).toBe('PACK_ALREADY_CLAIMED');
    await ownerApi().post(`/v1/admin/groups/${groupId}/packs`, { packSlug: 'starter' }).expect(200);
    expect((await ownerApi().post(`/v1/admin/groups/${groupId}/packs`, { packSlug: 'spicy' }).expect(403)).body.code).toBe('PACK_AGE_LOCKED');
    await ownerApi().post(`/v1/admin/groups/${groupId}/packs`, { packSlug: 'no-such-pack' }).expect(404);

    const detail = await ownerApi().get(`/v1/admin/groups/${groupId}`).expect(200);
    expect(detail.body.packs.filter((p: { paidWith: string }) => p.paidWith === 'FREE')).toHaveLength(2);
    expect(await prisma.auditLog.count({ where: { action: 'group.pack.grant', entityId: groupId } })).toBe(2);
  });

  it('moderation: report a message → queue preview → DELETE_CONTENT soft-deletes it', async () => {
    const today = await api(app, ana).get(`/v1/groups/${groupId}/today`).expect(200);
    const qid = today.body.slots.find((s: { slotKey: string }) => s.slotKey === 'DAILY').question.id as string;
    await api(app, ana).post(`/v1/groups/${groupId}/questions/${qid}/reveal`).expect(200);
    const q = await api(app, ana).get(`/v1/groups/${groupId}/questions/${qid}`).expect(200);
    const option = q.body.options.find((o: { userId: string | null }) => o.userId !== ana.userId) ?? q.body.options[0];
    await api(app, ana).post(`/v1/groups/${groupId}/questions/${qid}/answer`, { choice: [option.key] }).expect(200);
    const msg = await api(app, ana).post(`/v1/groups/${groupId}/questions/${qid}/messages`, { text: `ružna poruka ${tag}` }).expect(201);

    await api(app, sara).post('/v1/reports', { targetType: 'MESSAGE', targetId: msg.body.id, groupId, reason: 'HARASSMENT' }).expect(200);
    await api(app, mirza).post('/v1/reports', { targetType: 'MESSAGE', targetId: msg.body.id, groupId, reason: 'SPAM' }).expect(200);

    const queue = await supportApi().get('/v1/admin/reports?status=OPEN&targetType=MESSAGE&pageSize=100').expect(200);
    const item = queue.body.items.find((r: { targetId: string; reporter: { id: string } }) => r.targetId === msg.body.id && r.reporter.id === sara.userId);
    expect(item).toMatchObject({
      status: 'OPEN',
      openReportsOnTarget: 2,
      target: { exists: true, label: `ružna poruka ${tag}`, message: { author: { id: ana.userId }, deleted: false }, group: { id: groupId } },
    });

    const res = await supportApi().post(`/v1/admin/reports/${item.id}/resolve`, { action: 'DELETE_CONTENT', note: 'insult' }).expect(200);
    expect(res.body).toMatchObject({ alsoResolved: 1, report: { status: 'ACTIONED', target: { message: { deleted: true, text: null } } } });
    const m = await prisma.message.findUniqueOrThrow({ where: { id: msg.body.id } });
    expect(m.deletedAt).not.toBeNull();
    expect(m.text).toBeNull();
    expect((await supportApi().post(`/v1/admin/reports/${item.id}/resolve`, { action: 'DISMISS' }).expect(409)).body.code).toBe('INVALID_STATE');
    const actions = (await prisma.auditLog.findMany({ where: { entityId: { in: [item.id, msg.body.id] } } })).map((a) => a.action);
    expect(actions.sort()).toEqual(['message.delete', 'report.resolve']);

    const user = await ownerApi().get(`/v1/admin/users/${ana.userId}`).expect(200);
    expect(user.body.reportsAgainst.map((r: { targetId: string }) => r.targetId)).toContain(msg.body.id);
    const grp = await ownerApi().get(`/v1/admin/groups/${groupId}`).expect(200);
    expect(grp.body.reports.length).toBe(2);
  });

  it('moderation: worst questions list', async () => {
    const r = await supportApi().get('/v1/admin/moderation/worst-questions?minVotes=1&limit=5').expect(200);
    expect(Array.isArray(r.body.items)).toBe(true);
  });

  it('promo codes: create (upper-case, unique) → redeem in the app → stats; delete only unused; SUPPORT denied', async () => {
    const code = `e2e-${tag}`;
    expect((await supportApi().get('/v1/admin/promo-codes').expect(403)).body.code).toBe('FORBIDDEN_ROLE');
    const created = await ownerApi().post('/v1/admin/promo-codes', { code, coins: 123, maxUses: 5 }).expect(201);
    promoIds.push(created.body.id);
    expect(created.body).toMatchObject({ code: code.toUpperCase(), coins: 123, usedCount: 0, active: true, pack: null });
    expect((await ownerApi().post('/v1/admin/promo-codes', { code, coins: 1 }).expect(409)).body.code).toBe('ALREADY_EXISTS');
    await ownerApi().post('/v1/admin/promo-codes', { code: `nothing-${tag}` }).expect(400);

    const redeem = await api(app, sara).post('/v1/promo/redeem', { code }).expect(200);
    expect(redeem.body).toMatchObject({ coins: 123 });
    const got = await ownerApi().get(`/v1/admin/promo-codes/${created.body.id}`).expect(200);
    expect(got.body.usedCount).toBe(1);
    const red = await ownerApi().get(`/v1/admin/promo-codes/${created.body.id}/redemptions`).expect(200);
    expect(red.body).toMatchObject({ total: 1, items: [{ user: { id: sara.userId } }] });

    expect((await ownerApi().delete(`/v1/admin/promo-codes/${created.body.id}`).expect(409)).body.code).toBe('INVALID_STATE');
    const off = await ownerApi().patch(`/v1/admin/promo-codes/${created.body.id}`, { active: false }).expect(200);
    expect(off.body.active).toBe(false);
    expect((await api(app, mirza).post('/v1/promo/redeem', { code }).expect(400)).body.code).toBe('PROMO_INVALID');
    await ownerApi().patch(`/v1/admin/promo-codes/${created.body.id}`, { maxUses: 0 }).expect(400);
    const on = await ownerApi().patch(`/v1/admin/promo-codes/${created.body.id}`, { active: true, maxUses: 2 }).expect(200);
    expect(on.body).toMatchObject({ active: true, maxUses: 2 });

    const list = await ownerApi().get(`/v1/admin/promo-codes?q=${tag}&status=active`).expect(200);
    expect(list.body.items.map((p: { id: string }) => p.id)).toEqual([created.body.id]);

    const unused = await ownerApi().post('/v1/admin/promo-codes', { code: `e2e-pack-${tag}`, packSlug: 'jobs', premium: true }).expect(201);
    promoIds.push(unused.body.id);
    expect(unused.body).toMatchObject({ pack: { slug: 'jobs' }, premium: true, maxUses: 1 });
    await ownerApi().delete(`/v1/admin/promo-codes/${unused.body.id}`).expect(200);
    expect(await prisma.auditLog.count({ where: { entity: 'promoCode', entityId: { in: promoIds } } })).toBe(5);
  });

  it('groups: soft delete', async () => {
    await supportApi().delete(`/v1/admin/groups/${group2Id}`).expect(200);
    expect((await prisma.group.findUniqueOrThrow({ where: { id: group2Id } })).deletedAt).not.toBeNull();
    expect((await supportApi().delete(`/v1/admin/groups/${group2Id}`).expect(409)).body.code).toBe('INVALID_STATE');
    const deleted = await supportApi().get(`/v1/admin/groups?status=deleted&q=${group2Id}`).expect(200);
    expect(deleted.body.items[0]).toMatchObject({ id: group2Id, status: 'deleted' });
  });
});
