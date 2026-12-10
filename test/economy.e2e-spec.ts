import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../src/questions/dispatch.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { env } from '../src/config/env.js';
import { addDays, localDate, zonedToUtc } from '../src/common/time.js';
import { api, createTestApp, signUp, type TestUser } from './helpers.js';

const TZ = 'Europe/Sarajevo';

/** Faza 3: coins, packs, own questions, streak save, promo codes, referral, RevenueCat, rewarded ads (PLAN §7). */
describe('Economy (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let admin: TestUser;
  let sara: TestUser;
  let mirza: TestUser;
  let newbie: TestUser;
  let groupId: string;
  let inviteCode: string;
  const users = () => [admin, sara, mirza, newbie];
  const balance = async (u: TestUser) => (await api(app, u).get('/v1/me/coins').expect(200)).body.balance as number;
  const rc = (event: Record<string, unknown>) =>
    api(app)
      .post('/v1/webhooks/revenuecat', { event })
      .set('Authorization', env().REVENUECAT_WEBHOOK_AUTH ?? '');

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    [admin, sara, mirza, newbie] = await Promise.all([signUp(app), signUp(app), signUp(app), signUp(app)]);
    const g = await api(app, admin)
      .post('/v1/groups', { name: 'Ekonomija', nickname: 'Admir', dailyTime: '09:00', timezone: TZ })
      .expect(201);
    groupId = g.body.id;
    inviteCode = g.body.inviteCode;
    await api(app, sara).post('/v1/groups/join', { inviteCode, nickname: 'Sara' }).expect(200);
    await api(app, mirza).post('/v1/groups/join', { inviteCode, nickname: 'Mirza' }).expect(200);
  });

  afterAll(async () => {
    if (groupId) await prisma.group.delete({ where: { id: groupId } });
    const ids = users().map((u) => u.userId);
    await prisma.purchase.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  const daily = async (u: TestUser) => {
    const today = await api(app, u).get(`/v1/groups/${groupId}/today`).expect(200);
    return today.body.slots.find((s: { slotKey: string }) => s.slotKey === 'DAILY').question.id as string;
  };
  const vote = async (u: TestUser, qid: string) => {
    await api(app, u).post(`/v1/groups/${groupId}/questions/${qid}/reveal`).expect(200);
    const q = await api(app, u).get(`/v1/groups/${groupId}/questions/${qid}`).expect(200);
    const option = q.body.options.find((o: { userId: string | null }) => o.userId !== u.userId) ?? q.body.options[0];
    return api(app, u).post(`/v1/groups/${groupId}/questions/${qid}/answer`, { choice: [option.key] }).expect(200);
  };

  it('voting earns coins: +1 per answer, +5 for the first answer of the day', async () => {
    const res = await vote(sara, await daily(sara));
    expect(res.body.coinsEarned).toBe(6);
    expect(await balance(sara)).toBe(6);
    const tx = await api(app, sara).get('/v1/me/coins/transactions').expect(200);
    expect(tx.body.items.map((t: { reason: string }) => t.reason).sort()).toEqual(['ANSWER', 'FIRST_ANSWER_OF_DAY']);
  });

  it('promo code: coins once per user', async () => {
    const r = await api(app, admin).post('/v1/promo/redeem', { code: 'spillit-coins' }).expect(200);
    expect(r.body).toMatchObject({ coins: 10_000, premium: false, pack: null });
    const again = await api(app, admin).post('/v1/promo/redeem', { code: 'SPILLIT-COINS' }).expect(409);
    expect(again.body.code).toBe('PROMO_USED');
    expect((await api(app, admin).post('/v1/promo/redeem', { code: 'NOPE-123' }).expect(400)).body.code).toBe('PROMO_INVALID');
  });

  it('packs tab: sections, the free starter pack once, 18+ locked', async () => {
    const list = await api(app, admin).get(`/v1/groups/${groupId}/packs`).expect(200);
    expect(list.body.sections.length).toBeGreaterThan(3);
    const all = list.body.sections.flatMap((s: { packs: unknown[] }) => s.packs);
    expect(all.find((p: { slug: string }) => p.slug === 'spicy')).toMatchObject({ lock: 'AGE', ageRating: 'AGE_18' });
    expect(all.find((p: { slug: string }) => p.slug === 'starter')).toMatchObject({ priceCoins: 0, lock: null, owned: false });

    const detail = await api(app, admin).get(`/v1/groups/${groupId}/packs/what-would-you-do`).expect(200);
    expect(detail.body.examples).toHaveLength(3);
    expect(detail.body.examples.join(' ')).not.toContain('{X}');

    const free = await api(app, sara).post(`/v1/groups/${groupId}/packs/starter/unlock`, { idempotencyKey: randomUUID() }).expect(200);
    expect(free.body.firstQuestionId).toBeTruthy();
    const again = await api(app, sara).post(`/v1/groups/${groupId}/packs/starter/unlock`, { idempotencyKey: randomUUID() }).expect(409);
    expect(['PACK_ACTIVE', 'PACK_ALREADY_CLAIMED']).toContain(again.body.code);
    const spicy = await api(app, admin).post(`/v1/groups/${groupId}/packs/spicy/unlock`, { idempotencyKey: randomUUID() }).expect(403);
    expect(spicy.body.code).toBe('PACK_AGE_LOCKED');

    const today = await api(app, mirza).get(`/v1/groups/${groupId}/today`).expect(200);
    expect(today.body.slots.find((s: { kind: string }) => s.kind === 'PACK')).toMatchObject({ state: 'READY', pack: { slug: 'starter' } });
  });

  it('unlock with coins: charged once per idempotency key, blocked while active, insufficient coins', async () => {
    const key = randomUUID();
    const before = await balance(admin);
    const r1 = await api(app, admin).post(`/v1/groups/${groupId}/packs/jobs/unlock`, { idempotencyKey: key }).expect(200);
    const r2 = await api(app, admin).post(`/v1/groups/${groupId}/packs/jobs/unlock`, { idempotencyKey: key }).expect(200);
    expect(r2.body.groupPackId).toBe(r1.body.groupPackId);
    expect(await balance(admin)).toBe(before - 5000);
    const active = await api(app, admin).post(`/v1/groups/${groupId}/packs/jobs/unlock`, { idempotencyKey: randomUUID() }).expect(409);
    expect(active.body.code).toBe('PACK_ACTIVE');
    const poor = await api(app, mirza).post(`/v1/groups/${groupId}/packs/class/unlock`, { idempotencyKey: randomUUID() }).expect(409);
    expect(poor.body.code).toBe('INSUFFICIENT_COINS');
  });

  it('own question: costs coins, appears as a CUSTOM slot with the author', async () => {
    const before = await balance(admin);
    const r = await api(app, admin)
      .post(`/v1/groups/${groupId}/questions/custom`, {
        kind: 'OPTIONS',
        text: 'Pizza ili ćevapi za team building?',
        options: ['Pizza', 'Ćevapi'],
        idempotencyKey: randomUUID(),
      })
      .expect(200);
    expect(r.body.balance).toBe(before - 300);
    const today = await api(app, sara).get(`/v1/groups/${groupId}/today`).expect(200);
    const slot = today.body.slots.find((s: { kind: string }) => s.kind === 'CUSTOM');
    expect(slot).toMatchObject({ state: 'READY', question: { id: r.body.questionId, author: { userId: admin.userId } } });
    const answer = await vote(sara, r.body.questionId);
    expect(answer.body.coinsEarned).toBe(1); // not a question of the day → no first-answer bonus
  });

  it('streak save: a streak lost at close can be bought back', async () => {
    const dispatch = app.get(DispatchService);
    await prisma.groupMember.updateMany({ where: { groupId, userId: admin.userId }, data: { streak: 5 } });
    const tomorrow = zonedToUtc(addDays(localDate(TZ), 1), '09:01', TZ);
    await dispatch.dispatchGroup(groupId, tomorrow);
    const detail = await api(app, admin).get(`/v1/groups/${groupId}`).expect(200);
    expect(detail.body.me).toMatchObject({ streak: 0, lostStreak: 5 });
    const before = await balance(admin);
    const saved = await api(app, admin).post(`/v1/groups/${groupId}/streak-save`).expect(200);
    expect(saved.body).toMatchObject({ streak: 5, paidCoins: 200, balance: before - 200 });
    expect((await api(app, admin).post(`/v1/groups/${groupId}/streak-save`).expect(409)).body.code).toBe('STREAK_NOT_SAVABLE');
  });

  it('referral: a new friend joining with my link and voting gives me coins', async () => {
    const me = await api(app, admin).get(`/v1/groups/${groupId}`).expect(200);
    const code = new URL(me.body.inviteUrl).searchParams.get('r');
    expect(code).toBeTruthy();
    await api(app, newbie).post('/v1/groups/join', { inviteCode, nickname: 'Novi', referralCode: code }).expect(200);
    const before = await balance(admin);
    const q = await prisma.groupQuestion.findFirstOrThrow({ where: { groupId, status: { not: 'CLOSED' }, slotKey: 'DAILY' } });
    await vote(newbie, q.id);
    expect(await balance(admin)).toBe(before + 250);
    const summary = await api(app, admin).get('/v1/me/referrals').expect(200);
    expect(summary.body).toMatchObject({ qualified: 1, neededForPremium: 6 });
  });

  it('RevenueCat: coin purchase is idempotent, refund takes the coins back', async () => {
    const tx = `GPA.${randomUUID()}`;
    const event = { id: randomUUID(), type: 'NON_RENEWING_PURCHASE', app_user_id: mirza.userId, product_id: 'coins_1000', transaction_id: tx, store: 'PLAY_STORE', price: 0.99, currency: 'EUR', price_in_purchased_currency: 0.95 };
    await api(app).post('/v1/webhooks/revenuecat', { event }).set('Authorization', 'wrong').expect(401);
    const before = await balance(mirza);
    expect((await rc(event).expect(200)).body.status).toBe('ok');
    expect((await rc({ ...event, id: randomUUID() }).expect(200)).body.status).toBe('duplicate');
    expect(await balance(mirza)).toBe(before + 1000);
    await rc({ id: randomUUID(), type: 'CANCELLATION', cancel_reason: 'CUSTOMER_SUPPORT', app_user_id: mirza.userId, product_id: 'coins_1000', transaction_id: tx }).expect(200);
    expect(await balance(mirza)).toBe(before);
  });

  it('RevenueCat: premium group adds a bonus question every day', async () => {
    await rc({
      id: randomUUID(),
      type: 'NON_RENEWING_PURCHASE',
      app_user_id: sara.userId,
      product_id: 'premium_group',
      transaction_id: `GPA.${randomUUID()}`,
      store: 'PLAY_STORE',
      subscriber_attributes: { groupId: { value: groupId } },
    }).expect(200);
    expect((await api(app, sara).get(`/v1/groups/${groupId}`).expect(200)).body.isPremium).toBe(true);
    const dayAfter = zonedToUtc(addDays(localDate(TZ), 2), '09:01', TZ);
    await app.get(DispatchService).dispatchGroup(groupId, dayAfter);
    const bonus = await prisma.groupQuestion.findFirst({ where: { groupId, slotKey: 'BONUS:1' } });
    expect(bonus).toBeTruthy();
  });

  it('rewarded ads (test builds): limited per day', async () => {
    const s = await api(app, newbie).get('/v1/me/coins').expect(200);
    expect(s.body.adDevClaim).toBe(true);
    const left = s.body.adRewardsLeftToday as number;
    for (let i = 0; i < left; i++) {
      await api(app, newbie).post('/v1/coins/rewarded-ad', { nonce: randomUUID() }).expect(200);
    }
    const over = await api(app, newbie).post('/v1/coins/rewarded-ad', { nonce: randomUUID() }).expect(409);
    expect(over.body.code).toBe('AD_LIMIT_REACHED');
  });
});
