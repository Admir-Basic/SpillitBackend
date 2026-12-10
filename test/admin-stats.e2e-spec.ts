import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { hashPassword } from '../src/admin/core/password.js';
import { createTestApp, signUp, type TestUser } from './helpers.js';

/** Faza 4: overview / purchase / economy statistics + purchases table (PLAN §10.1, §10.5). */
describe('Admin stats (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let buyer: TestUser;
  const tag = randomUUID().slice(0, 8);
  const admins = {
    OWNER: { email: `stats-owner-${tag}@test.local`, password: 'owner-password-1' },
    SUPPORT: { email: `stats-support-${tag}@test.local`, password: 'support-password-1' },
    CONTENT: { email: `stats-content-${tag}@test.local`, password: 'content-password-1' },
  } as const;
  const tokens: Record<keyof typeof admins, string> = { OWNER: '', SUPPORT: '', CONTENT: '' };
  const http = () => request(app.getHttpServer());
  const as = (role: keyof typeof admins, url: string) => http().get(url).set('Authorization', `Bearer ${tokens[role]}`);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    for (const [role, a] of Object.entries(admins) as [keyof typeof admins, { email: string; password: string }][]) {
      await prisma.adminUser.create({ data: { email: a.email, role, passwordHash: await hashPassword(a.password) } });
      const res = await http().post('/v1/admin/auth/login').send(a).expect(200);
      tokens[role] = res.body.accessToken;
    }
    buyer = await signUp(app);
    const now = new Date();
    await prisma.purchase.createMany({
      data: [
        {
          userId: buyer.userId,
          store: 'APP_STORE',
          productId: 'coins_1000',
          productType: 'COINS',
          transactionId: `stats-${tag}-1`,
          priceAmount: 0.99,
          currency: 'USD',
          priceUsd: 0.99,
          country: 'BA',
        },
        {
          userId: buyer.userId,
          store: 'PLAY_STORE',
          productId: 'premium_profile',
          productType: 'PREMIUM_PROFILE',
          transactionId: `stats-${tag}-2`,
          priceAmount: 4.99,
          currency: 'USD',
          priceUsd: 4.99,
          country: 'DE',
          status: 'REFUNDED',
          refundedAt: now,
        },
      ],
    });
  });

  afterAll(async () => {
    await prisma.purchase.deleteMany({ where: { userId: buyer.userId } });
    await prisma.user.delete({ where: { id: buyer.userId } });
    const rows = await prisma.adminUser.findMany({ where: { email: { in: Object.values(admins).map((a) => a.email) } } });
    await prisma.auditLog.deleteMany({ where: { adminId: { in: rows.map((a) => a.id) } } });
    await prisma.adminUser.deleteMany({ where: { id: { in: rows.map((a) => a.id) } } });
    await app.close();
  });

  it('overview: totals, series, retention; revenue only for finance roles', async () => {
    const owner = await as('OWNER', '/v1/admin/stats/overview?days=14').expect(200);
    expect(owner.body.totals.users).toBeGreaterThan(0);
    expect(owner.body.totals.newUsersToday).toBeGreaterThan(0);
    expect(typeof owner.body.totals.revenueTodayUsd).toBe('number');
    expect(typeof owner.body.totals.revenue30dUsd).toBe('number');
    expect(owner.body.series).toHaveLength(14);
    const today = owner.body.series.at(-1);
    expect(today.date).toBe(new Date().toISOString().slice(0, 10));
    expect(today.registrations).toBeGreaterThan(0);
    expect(typeof today.revenueUsd).toBe('number');
    expect(owner.body.retention).toHaveLength(8);
    expect(owner.body.retention[0]).toEqual(
      expect.objectContaining({ week: expect.any(String), size: expect.any(Number) }),
    );

    for (const role of ['SUPPORT', 'CONTENT'] as const) {
      const res = await as(role, '/v1/admin/stats/overview').expect(200);
      expect(res.body.series).toHaveLength(30);
      expect(res.body.totals.revenueTodayUsd).toBeNull();
      expect(res.body.totals.revenue30dUsd).toBeNull();
      expect(res.body.series.every((d: { revenueUsd: unknown }) => d.revenueUsd === null)).toBe(true);
    }
  });

  it('finance endpoints are forbidden for SUPPORT', async () => {
    for (const url of [
      '/v1/admin/stats/purchases',
      '/v1/admin/stats/economy',
      '/v1/admin/purchases',
      '/v1/admin/purchases/export',
    ]) {
      const res = await as('SUPPORT', url).expect(403);
      expect(res.body.code).toBe('FORBIDDEN_ROLE');
    }
  });

  it('purchase stats: gross, refunds, net with store fee, breakdowns', async () => {
    const res = await as('OWNER', '/v1/admin/stats/purchases?granularity=week&fee=0.3').expect(200);
    const s = res.body;
    expect(s.fee).toBe(0.3);
    expect(s.summary.grossUsd).toBeGreaterThanOrEqual(5.98);
    expect(s.summary.refundsUsd).toBeGreaterThanOrEqual(4.99);
    expect(s.summary.netUsd).toBeCloseTo(s.summary.grossUsd - s.summary.refundsUsd, 2);
    expect(s.summary.estimatedNetUsd).toBeCloseTo(s.summary.netUsd * 0.7, 1);
    expect(s.summary.payingUsers).toBeGreaterThanOrEqual(1);
    expect(s.summary.payingShare).toBeGreaterThan(0);
    expect(s.byPeriod.length).toBeGreaterThanOrEqual(5);
    expect(s.byStore.map((r: { store: string }) => r.store)).toEqual(['APP_STORE', 'PLAY_STORE']);
    expect(s.byProductType.map((r: { productType: string }) => r.productType)).toEqual([
      'COINS',
      'PACK',
      'PREMIUM_PROFILE',
      'PREMIUM_GROUP',
    ]);
    expect(s.byCountry.find((r: { country: string }) => r.country === 'DE')?.refunds).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(s.packs)).toBe(true);

    await as('OWNER', '/v1/admin/stats/purchases?from=2026-12-10&to=2026-12-01').expect(400);
  });

  it('economy stats: every coin reason, balances, top earners, rewarded ads per day', async () => {
    const res = await as('OWNER', '/v1/admin/stats/economy').expect(200);
    expect(res.body.byReason).toHaveLength(15);
    expect(res.body.totals.net).toBe(res.body.totals.issued - res.body.totals.spent);
    expect(res.body.rewardedAds).toHaveLength(30);
    expect(res.body.topEarners.length).toBeLessThanOrEqual(20);
    expect(typeof res.body.balances.average).toBe('number');
  });

  it('purchases table with filters + CSV export', async () => {
    const page = await as('OWNER', `/v1/admin/purchases?userId=${buyer.userId}&pageSize=1`).expect(200);
    expect(page.body.total).toBe(2);
    expect(page.body.items).toHaveLength(1);
    const refunded = await as('OWNER', `/v1/admin/purchases?userId=${buyer.userId}&status=REFUNDED`).expect(200);
    expect(refunded.body.items).toEqual([
      expect.objectContaining({ transactionId: `stats-${tag}-2`, priceUsd: 4.99, store: 'PLAY_STORE', status: 'REFUNDED' }),
    ]);

    const csv = await as('OWNER', `/v1/admin/purchases/export?userId=${buyer.userId}&sort=priceUsd_desc`).expect(200);
    expect(csv.body.filename).toMatch(/^purchases-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(csv.body.rows).toBe(2);
    const lines = csv.body.content.trim().split('\n');
    expect(lines[0]).toContain('transactionId');
    expect(lines[1]).toContain(`stats-${tag}-2`);
  });
});
