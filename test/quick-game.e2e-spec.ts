import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { AppConfigService } from '../src/app-config/app-config.service.js';
import { PushQueue } from '../src/push/push.queue.js';
import { RealtimeEmitter } from '../src/realtime/realtime.emitter.js';
import { QuickStaleService } from '../src/quick/quick-stale.service.js';
import { api, createTestApp, signUp, type TestUser } from './helpers.js';

const TZ = 'Europe/Sarajevo';

/** Quick game (PLAN §3.7): admin-run rounds, results as soon as everyone voted, never a daily slot. */
describe('Quick game (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let admin: TestUser;
  let sara: TestUser;
  let mirza: TestUser;
  let groupId: string;
  let gameId: string;
  const suffix = randomUUID().slice(0, 8);
  const quickSlug = `test-quick-${suffix}`;
  const dailySlug = `test-replay-${suffix}`;
  const packIds: string[] = [];
  const base = () => `/v1/groups/${groupId}/quick`;

  const createPack = async (slug: string, mode: 'QUICK' | 'DAILY', priceCoins: number) => {
    const pack = await prisma.pack.create({
      data: {
        slug,
        mode,
        name: { en: `Test ${slug}`, bs: `Test ${slug}` },
        emoji: '🎮',
        priceCoins,
        questionsPerPurchase: 3,
        minMembers: 3,
        isActive: true,
        templates: {
          create: [
            { type: 'PICK_ONE', text: { en: `${slug} who sings first?` }, minMembers: 2 },
            { type: 'PICK_ONE', text: { en: `${slug} who dances first?` }, minMembers: 2 },
            { type: 'PICK_ONE', text: { en: `${slug} who laughs first?` }, minMembers: 2 },
            { type: 'YES_NO', text: { en: `${slug} pineapple pizza?` }, isAnonymous: true },
            { type: 'YES_NO', text: { en: `${slug} cats over dogs?` } },
            {
              type: 'WOULD_YOU_RATHER',
              text: { en: `${slug} beach or mountains?` },
              options: [
                { key: 'a', emoji: '🏖️', label: { en: 'Beach' } },
                { key: 'b', emoji: '🏔️', label: { en: 'Mountains' } },
              ],
            },
          ],
        },
      },
    });
    packIds.push(pack.id);
    return pack;
  };

  const game = (u: TestUser) => api(app, u).get(`${base()}/${gameId}`).expect(200);
  const vote = async (u: TestUser, questionId: string, expectStatus = 200) => {
    const q = await api(app, u).get(`/v1/groups/${groupId}/questions/${questionId}`).expect(200);
    return api(app, u)
      .post(`/v1/groups/${groupId}/questions/${questionId}/answer`, { choice: [q.body.options[0].key] })
      .expect(expectStatus);
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    [admin, sara, mirza] = await Promise.all([signUp(app), signUp(app), signUp(app, 'en')]);
    const g = await api(app, admin)
      .post('/v1/groups', { name: 'Brza ekipa', nickname: 'Admir', dailyTime: '09:00', timezone: TZ })
      .expect(201);
    groupId = g.body.id;
    await api(app, sara).post('/v1/groups/join', { inviteCode: g.body.inviteCode, nickname: 'Sara' }).expect(200);
    await api(app, mirza).post('/v1/groups/join', { inviteCode: g.body.inviteCode, nickname: 'Mirza' }).expect(200);
    await createPack(quickSlug, 'QUICK', 500);
    await createPack(dailySlug, 'DAILY', 500);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    if (groupId) await prisma.group.delete({ where: { id: groupId } });
    const ids = [admin, sara, mirza].map((u) => u.userId);
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    if (packIds.length) await prisma.pack.deleteMany({ where: { id: { in: packIds } } });
    await app.close();
  });

  it('lists QUICK packs (not owned yet → not playable); a game needs the pack first', async () => {
    const o = await api(app, admin).get(base()).expect(200);
    expect(o.body).toMatchObject({ activeGame: null, canHost: true, questionCounts: [5, 10, 15], minPlayers: 2 });
    const src = o.body.sources.find((s: { pack: { slug: string } }) => s.pack.slug === quickSlug);
    expect(src).toMatchObject({ kind: 'QUICK', playable: false, totalCount: 6, unplayedCount: 6, pack: { owned: false, mode: 'QUICK' } });
    // A daily pack the group never bought is not a replay source.
    expect(o.body.sources.some((s: { pack: { slug: string } }) => s.pack.slug === dailySlug)).toBe(false);
    expect((await api(app, sara).get(base()).expect(200)).body.canHost).toBe(false);

    const res = await api(app, admin).post(base(), { packSlug: quickSlug, questionCount: 5 }).expect(409);
    expect(res.body.code).toBe('QUICK_NOT_PLAYABLE');
  });

  it('unlocking a QUICK pack opens no daily slot and it cannot be bought twice', async () => {
    await api(app, admin).post('/v1/promo/redeem', { code: 'SPILLIT-COINS' }).expect(200);
    const unlock = await api(app, admin)
      .post(`/v1/groups/${groupId}/packs/${quickSlug}/unlock`, { idempotencyKey: randomUUID() })
      .expect(200);
    expect(unlock.body.firstQuestionId).toBeNull();
    const gp = await prisma.groupPack.findUniqueOrThrow({ where: { id: unlock.body.groupPackId } });
    expect(gp).toMatchObject({ totalQuestions: 0, remainingQuestions: 0 });

    const today = await api(app, admin).get(`/v1/groups/${groupId}/today`).expect(200);
    expect(today.body.slots.some((s: { kind: string }) => s.kind === 'PACK')).toBe(false);
    const packs = await api(app, admin).get(`/v1/groups/${groupId}/packs`).expect(200);
    expect(packs.body.played).toHaveLength(0);

    const again = await api(app, admin)
      .post(`/v1/groups/${groupId}/packs/${quickSlug}/unlock`, { idempotencyKey: randomUUID() })
      .expect(409);
    expect(again.body.code).toBe('PACK_ALREADY_OWNED');

    const o = await api(app, admin).get(base()).expect(200);
    const src = o.body.sources.find((s: { pack: { slug: string } }) => s.pack.slug === quickSlug);
    expect(src).toMatchObject({ playable: true, pack: { owned: true } });
  });

  it('only the admin creates a game; members get a push; one active game per group', async () => {
    const forbidden = await api(app, sara).post(base(), { packSlug: quickSlug, questionCount: 5 }).expect(403);
    expect(forbidden.body.code).toBe('ADMIN_ONLY');
    await api(app, admin).post(base(), { packSlug: quickSlug, questionCount: 7 }).expect(400);

    const push = vi.spyOn(app.get(PushQueue), 'enqueue');
    const res = await api(app, admin).post(base(), { packSlug: quickSlug, questionCount: 5 }).expect(200);
    gameId = res.body.id;
    expect(res.body).toMatchObject({
      status: 'LOBBY',
      kind: 'QUICK',
      currentIndex: -1,
      current: null,
      questionCount: 5,
      meJoined: true,
      canControl: true,
      playersCount: 1,
      host: { nickname: 'Admir' },
    });
    expect(push).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'quickGame',
        userIds: expect.arrayContaining([sara.userId, mirza.userId]),
        data: { type: 'quick', groupId, gameId },
      }),
    );
    push.mockRestore();

    const dup = await api(app, admin).post(base(), { packSlug: quickSlug, questionCount: 10 }).expect(409);
    expect(dup.body.code).toBe('QUICK_GAME_ACTIVE');
    expect((await api(app, sara).get(base()).expect(200)).body.activeGame.id).toBe(gameId);
  });

  it('join → start → everyone votes → the question closes and results are visible to all', async () => {
    const lonely = await api(app, admin).post(`${base()}/${gameId}/start`).expect(409);
    expect(lonely.body.code).toBe('QUICK_NOT_ENOUGH_PLAYERS');
    await api(app, sara).post(`${base()}/${gameId}/start`).expect(403);

    const joined = await api(app, sara).post(`${base()}/${gameId}/join`).expect(200);
    expect(joined.body).toMatchObject({ meJoined: true, canControl: false, playersCount: 2 });
    await api(app, sara).post(`${base()}/${gameId}/join`).expect(200);
    await api(app, mirza).post(`${base()}/${gameId}/join`).expect(200);

    const started = await api(app, admin).post(`${base()}/${gameId}/start`).expect(200);
    expect(started.body).toMatchObject({ status: 'PLAYING', currentIndex: 0, playersCount: 3 });
    expect(started.body.current).toMatchObject({ status: 'OPEN', kind: 'QUICK', quickGameId: gameId, eligibleCount: 3, closesAt: null });
    expect(started.body.current.pack.slug).toBe(quickSlug);
    const q1 = started.body.current.id as string;

    await vote(sara, q1);
    expect((await game(sara)).body.current.results).not.toBeNull();
    expect((await game(mirza)).body.current.results).toBeNull();
    await vote(admin, q1);
    const last = await vote(mirza, q1);
    expect(last.body.status).toBe('CLOSED');
    const g = await game(mirza);
    expect(g.body.current).toMatchObject({ id: q1, status: 'CLOSED' });
    expect(g.body.current.results.totalVotes).toBe(3);
    expect(g.body.answeredCount).toBe(3);
  });

  it('quick answers: no first-answer bonus or streak, coins capped per day', async () => {
    const config = app.get(AppConfigService);
    const real = await config.getPublicConfig();
    vi.spyOn(config, 'getPublicConfig').mockResolvedValue({ ...real, limits: { ...real.limits, quickCoinAnswersPerDay: 2 } });
    try {
      // Next requires the current question closed.
      const n = await api(app, admin).post(`${base()}/${gameId}/next`).expect(200);
      expect(n.body).toMatchObject({ currentIndex: 1, current: { status: 'OPEN' } });
      await expect(api(app, admin).post(`${base()}/${gameId}/next`).expect(409)).resolves.toMatchObject({
        body: { code: 'QUICK_QUESTION_OPEN' },
      });
      const q2 = n.body.current.id as string;
      // Sara's 2nd quick answer today: +1 (cap 2), no +5 first answer of the day.
      expect((await vote(sara, q2)).body.coinsEarned).toBe(1);

      // Admin reveals early → results for Mirza who didn't vote; voting is closed.
      const r = await api(app, admin).post(`${base()}/${gameId}/reveal`).expect(200);
      expect(r.body.current.status).toBe('CLOSED');
      expect((await game(mirza)).body.current.results).not.toBeNull();
      expect((await vote(mirza, q2, 409)).body.code).toBe('QUESTION_CLOSED');

      const n3 = await api(app, admin).post(`${base()}/${gameId}/next`).expect(200);
      // 3rd quick answer today: over the cap → 0 coins.
      expect((await vote(sara, n3.body.current.id)).body.coinsEarned).toBe(0);
    } finally {
      vi.restoreAllMocks();
    }
    const member = await prisma.groupMember.findUniqueOrThrow({ where: { groupId_userId: { groupId, userId: sara.userId } } });
    expect(member.streak).toBe(0);
    const firstOfDay = await prisma.coinTransaction.count({ where: { userId: sara.userId, reason: 'FIRST_ANSWER_OF_DAY' } });
    expect(firstOfDay).toBe(0);
  });

  it('plays to the end and shows a summary', async () => {
    for (;;) {
      const g = (await game(admin)).body;
      if (g.status === 'FINISHED') break;
      if (g.current.status === 'OPEN') await api(app, admin).post(`${base()}/${gameId}/reveal`).expect(200);
      await api(app, admin).post(`${base()}/${gameId}/next`).expect(200);
    }
    const done = (await game(sara)).body;
    expect(done).toMatchObject({ status: 'FINISHED', current: null, currentIndex: 4 });
    expect(done.finishedAt).not.toBeNull();
    expect(done.summary.questions).toHaveLength(5);
    expect(done.summary.answersByPlayer).toHaveLength(3);
    for (const q of done.summary.questions) {
      if (q.isAnonymous) expect(q.winners).toEqual([]);
    }
    // 5 different questions in one round.
    expect(new Set(done.summary.questions.map((q: { text: string }) => q.text)).size).toBe(5);

    const o = (await api(app, sara).get(base()).expect(200)).body;
    expect(o.activeGame).toBeNull();
    expect(o.recent[0]).toMatchObject({ id: gameId, status: 'FINISHED', questionsPlayed: 5, playersCount: 3 });
    const src = o.sources.find((s: { pack: { slug: string } }) => s.pack.slug === quickSlug);
    expect(src.unplayedCount).toBe(1);
  });

  it('quick questions never show up in today, history or the home card', async () => {
    const today = await api(app, sara).get(`/v1/groups/${groupId}/today`).expect(200);
    expect(today.body.slots.every((s: { kind: string }) => s.kind !== 'QUICK')).toBe(true);
    const history = await api(app, sara).get(`/v1/groups/${groupId}/history`).expect(200);
    expect(history.body.items.some((i: { slotKey: string }) => i.slotKey.startsWith('QUICK:'))).toBe(false);
    expect(history.body.items.some((i: { kind: string }) => i.kind === 'QUICK')).toBe(false);
  });

  it('a used-up daily pack can be replayed; a lobby can be cancelled; stale lobbies expire', async () => {
    const daily = await prisma.pack.findUniqueOrThrow({ where: { slug: dailySlug } });
    await prisma.groupPack.create({
      data: { groupId, packId: daily.id, boughtById: admin.userId, paidWith: 'FREE', totalQuestions: 3, remainingQuestions: 0 },
    });
    const o = (await api(app, admin).get(base()).expect(200)).body;
    const replay = o.sources.find((s: { pack: { slug: string } }) => s.pack.slug === dailySlug);
    expect(replay).toMatchObject({ kind: 'REPLAY', playable: true, totalCount: 6 });

    const created = await api(app, admin).post(base(), { packSlug: dailySlug, questionCount: 15 }).expect(200);
    expect(created.body).toMatchObject({ kind: 'REPLAY', questionCount: 6 });
    const ended = await api(app, admin).post(`${base()}/${created.body.id}/end`).expect(200);
    expect(ended.body.status).toBe('CANCELLED');

    // Stale lobby (no activity for 30+ min) → cancelled by the worker job.
    const stale = await api(app, admin).post(base(), { packSlug: quickSlug, questionCount: 5 }).expect(200);
    await prisma.quickGame.update({ where: { id: stale.body.id }, data: { lastActivityAt: new Date(Date.now() - 31 * 60_000) } });
    const expirer = new QuickStaleService(prisma, app.get(RealtimeEmitter));
    expect(await expirer.expire()).toBeGreaterThanOrEqual(1);
    expect((await api(app, admin).get(`${base()}/${stale.body.id}`).expect(200)).body.status).toBe('CANCELLED');
  });
});
