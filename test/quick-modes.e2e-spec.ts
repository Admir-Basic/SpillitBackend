import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { AppConfigService } from '../src/app-config/app-config.service.js';
import { api, createTestApp, signUp, type TestUser } from './helpers.js';

const TZ = 'Europe/Sarajevo';

interface Opt {
  key: string;
  label: string;
}

/** Quick game modes: hot seat (PLAN §3.8) and guests through the web link (PLAN §3.12). */
describe('Quick game: hot seat + guests (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let admin: TestUser;
  let sara: TestUser;
  let mirza: TestUser;
  let g1: TestUser;
  let g2: TestUser;
  let g3: TestUser;
  let groupId: string;
  let inviteCode: string;
  const suffix = randomUUID().slice(0, 8);
  const hotSlug = `test-hot-${suffix}`;
  const fewSlug = `test-few-${suffix}`;
  const classicSlug = `test-classic-${suffix}`;
  const adultSlug = `test-adult-${suffix}`;
  const bannedWord = `ban${suffix}`;
  const packIds: string[] = [];
  const base = () => `/v1/groups/${groupId}/quick`;

  const predict = (slug: string, n: number, extra: object = {}) => ({
    type: 'PREDICT' as const,
    text: { en: `${slug} #${n}: what does {X} do?` },
    minMembers: 2,
    options: [
      { key: 'a', label: { en: 'This' } },
      { key: 'b', label: { en: 'That' } },
    ],
    ...extra,
  });
  const pick = (slug: string, n: number) => ({ type: 'PICK_ONE' as const, text: { en: `${slug} who #${n}?` }, minMembers: 2 });

  /** QUICK pack the group already owns. */
  const createPack = async (slug: string, templates: object[], ageRating: 'ALL' | 'AGE_18' = 'ALL') => {
    const pack = await prisma.pack.create({
      data: {
        slug,
        mode: 'QUICK',
        name: { en: `Test ${slug}`, bs: `Test ${slug}` },
        emoji: '🔥',
        priceCoins: 0,
        questionsPerPurchase: 5,
        minMembers: 3,
        ageRating,
        isActive: true,
        templates: { create: templates as never },
      },
    });
    packIds.push(pack.id);
    await prisma.groupPack.create({
      data: { groupId, packId: pack.id, boughtById: admin.userId, paidWith: 'FREE', totalQuestions: 0, remainingQuestions: 0 },
    });
    return pack;
  };

  const webSignUp = async (): Promise<TestUser> => {
    const installId = randomUUID();
    const res = await request(app.getHttpServer())
      .post('/v1/auth/anonymous')
      .send({ installId, platform: 'WEB', locale: 'en', timezone: TZ })
      .expect(200);
    return { userId: res.body.user.id, accessToken: res.body.accessToken, refreshToken: res.body.refreshToken, installId };
  };

  const state = (gameId: string, u: TestUser) => api(app, u).get(`${base()}/${gameId}`).expect(200);
  const vote = (u: TestUser, questionId: string, key: string, expectStatus = 200) =>
    api(app, u).post(`/v1/groups/${groupId}/questions/${questionId}/answer`, { choice: [key] }).expect(expectStatus);
  const guestState = (gameId: string, u: TestUser, expectStatus = 200) =>
    api(app, u).get(`/v1/quick-guest/games/${gameId}`).expect(expectStatus);
  const guestVote = (gameId: string, u: TestUser, questionId: string, key: string, expectStatus = 200) =>
    api(app, u).post(`/v1/quick-guest/games/${gameId}/questions/${questionId}/answer`, { choice: [key] }).expect(expectStatus);
  const withConfig = async (patch: { limits?: object; features?: object }, run: () => Promise<void>) => {
    const config = app.get(AppConfigService);
    const real = await config.getPublicConfig();
    const spy = vi.spyOn(config, 'getPublicConfig').mockResolvedValue({
      ...real,
      limits: { ...real.limits, ...patch.limits },
      features: { ...real.features, ...patch.features },
    });
    try {
      await run();
    } finally {
      spy.mockRestore();
    }
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    [admin, sara, mirza] = await Promise.all([signUp(app), signUp(app), signUp(app, 'en')]);
    const g = await api(app, admin)
      .post('/v1/groups', { name: 'Vruća ekipa', nickname: 'Admir', dailyTime: '09:00', timezone: TZ })
      .expect(201);
    groupId = g.body.id;
    inviteCode = g.body.inviteCode;
    await api(app, sara).post('/v1/groups/join', { inviteCode, nickname: 'Sara' }).expect(200);
    await api(app, mirza).post('/v1/groups/join', { inviteCode, nickname: 'Mirza' }).expect(200);
    await createPack(hotSlug, [
      ...[1, 2, 3, 4, 5].map((n) => predict(hotSlug, n)),
      // Anonymous in the pack — a hot seat round still plays it openly.
      predict(hotSlug, 6, { isAnonymous: true }),
      pick(hotSlug, 1),
      pick(hotSlug, 2),
    ]);
    await createPack(fewSlug, [...[1, 2, 3, 4].map((n) => predict(fewSlug, n)), pick(fewSlug, 1), pick(fewSlug, 2)]);
    await createPack(classicSlug, [1, 2, 3, 4, 5].map((n) => pick(classicSlug, n)));
    await createPack(adultSlug, [1, 2].map((n) => pick(adultSlug, n)), 'AGE_18');
    await prisma.bannedWord.create({ data: { locale: 'en', word: bannedWord } });
    [g1, g2, g3] = await Promise.all([webSignUp(), webSignUp(), webSignUp()]);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await prisma.bannedWord.deleteMany({ where: { word: bannedWord } });
    if (groupId) await prisma.group.delete({ where: { id: groupId } });
    const ids = [admin, sara, mirza, g1, g2, g3].filter(Boolean).map((u) => u.userId);
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    if (packIds.length) await prisma.pack.deleteMany({ where: { id: { in: packIds } } });
    await app.close();
  });

  // ───────────── Hot seat ─────────────

  describe('hot seat', () => {
    let gameId: string;

    it('sources report hotSeatCount; a round needs a member target and 5 PREDICT questions', async () => {
      const o = (await api(app, admin).get(base()).expect(200)).body;
      expect(o.hotSeatMinQuestions).toBe(5);
      const src = (slug: string) => o.sources.find((s: { pack: { slug: string } }) => s.pack.slug === slug);
      expect(src(hotSlug)).toMatchObject({ playable: true, totalCount: 8, hotSeatCount: 6 });
      expect(src(fewSlug)).toMatchObject({ playable: true, hotSeatCount: 4 });
      expect(src(classicSlug)).toMatchObject({ hotSeatCount: 0 });

      const few = await api(app, admin)
        .post(base(), { packSlug: fewSlug, questionCount: 5, mode: 'HOT_SEAT', targetUserId: sara.userId })
        .expect(409);
      expect(few.body.code).toBe('QUICK_HOT_SEAT_UNAVAILABLE');
      await api(app, admin).post(base(), { packSlug: hotSlug, questionCount: 5, mode: 'HOT_SEAT' }).expect(400);
      // A guest account / stranger is not a member of the group.
      await api(app, admin).post(base(), { packSlug: hotSlug, questionCount: 5, mode: 'HOT_SEAT', targetUserId: g1.userId }).expect(400);
      await withConfig({ features: { hotSeat: false } }, async () => {
        const off = await api(app, admin)
          .post(base(), { packSlug: hotSlug, questionCount: 5, mode: 'HOT_SEAT', targetUserId: sara.userId })
          .expect(400);
        expect(off.body.code).toBe('FEATURE_DISABLED');
      });
    });

    it('creates the round with the target as a player; questionCount is capped by the PREDICT pool', async () => {
      const res = await api(app, admin)
        .post(base(), { packSlug: hotSlug, questionCount: 10, mode: 'HOT_SEAT', targetUserId: sara.userId })
        .expect(200);
      gameId = res.body.id;
      expect(res.body).toMatchObject({
        status: 'LOBBY',
        mode: 'HOT_SEAT',
        target: { userId: sara.userId, nickname: 'Sara' },
        questionCount: 6,
        playersCount: 2,
        guestsEnabled: false,
        joinUrl: null,
        guestIds: [],
      });
      expect(res.body.players.map((p: { nickname: string }) => p.nickname).sort()).toEqual(['Admir', 'Sara']);
      expect((await state(gameId, sara)).body.meJoined).toBe(true);
    });

    it('plays only PREDICT questions about the target, never anonymous; the target answer shows once CLOSED', async () => {
      await api(app, mirza).post(`${base()}/${gameId}/join`).expect(200);
      const started = (await api(app, admin).post(`${base()}/${gameId}/start`).expect(200)).body;
      const q1 = started.current;
      expect(q1).toMatchObject({ type: 'PREDICT', isAnonymous: false, status: 'OPEN', canPredict: false });
      expect(q1.text).toContain('what does Sara do?');
      expect(q1.hotSeat).toEqual({ member: expect.objectContaining({ userId: sara.userId, nickname: 'Sara' }), answer: null });

      await vote(sara, q1.id, 'a');
      const afterAdmin = (await vote(admin, q1.id, 'a')).body;
      // Admin voted and sees the results, but not yet which option the target picked.
      expect(afterAdmin.results).not.toBeNull();
      expect(afterAdmin.status).toBe('OPEN');
      expect(afterAdmin.hotSeat.answer).toBeNull();
      const closed = (await vote(mirza, q1.id, 'b')).body;
      expect(closed.status).toBe('CLOSED');
      expect(closed.hotSeat).toMatchObject({ member: { userId: sara.userId }, answer: ['a'] });
      expect((await state(gameId, admin)).body.current.hotSeat.answer).toEqual(['a']);

      // Question 2: the target does not vote → admin reveals; no "right" answer.
      const q2 = (await api(app, admin).post(`${base()}/${gameId}/next`).expect(200)).body.current;
      await vote(admin, q2.id, 'a');
      await vote(mirza, q2.id, 'a');
      const revealed = (await api(app, admin).post(`${base()}/${gameId}/reveal`).expect(200)).body.current;
      expect(revealed).toMatchObject({ status: 'CLOSED', hotSeat: { answer: null } });

      // Questions 3–6: everyone agrees with the target.
      for (let i = 2; i < 6; i++) {
        const q = (await api(app, admin).post(`${base()}/${gameId}/next`).expect(200)).body.current;
        expect(q).toMatchObject({ type: 'PREDICT', isAnonymous: false });
        expect(q.text).toContain('Sara');
        await vote(sara, q.id, 'b');
        await vote(admin, q.id, 'b');
        expect((await vote(mirza, q.id, 'b')).body.status).toBe('CLOSED');
      }
    });

    it('summary has knowsBest: matches with the target, questions the target skipped do not count', async () => {
      const done = (await api(app, admin).post(`${base()}/${gameId}/next`).expect(200)).body;
      expect(done).toMatchObject({ status: 'FINISHED', mode: 'HOT_SEAT', target: { userId: sara.userId } });
      expect(done.summary.questions).toHaveLength(6);
      expect(done.summary.questions.every((q: { type: string; isAnonymous: boolean }) => q.type === 'PREDICT' && !q.isAnonymous)).toBe(true);
      expect(done.summary.knowsBest).toEqual([
        { member: expect.objectContaining({ userId: admin.userId, nickname: 'Admir' }), matches: 5, total: 5 },
        { member: expect.objectContaining({ userId: mirza.userId }), matches: 4, total: 5 },
      ]);
      expect(done.summary.answersByPlayer).toHaveLength(3);
      // PICK_ONE templates of the pack were never drawn.
      expect(await prisma.groupQuestion.count({ where: { quickGameId: gameId, type: { not: 'PREDICT' } } })).toBe(0);
    });
  });

  // ───────────── Guests ─────────────

  describe('guests', () => {
    let gameId: string;
    let code: string;

    it('the admin opens the web link; the public preview shows no group data', async () => {
      const created = (await api(app, admin).post(base(), { packSlug: classicSlug, questionCount: 5 }).expect(200)).body;
      gameId = created.id;
      expect(created).toMatchObject({ mode: 'CLASSIC', target: null, guestsEnabled: false, joinUrl: null });

      expect((await api(app, sara).post(`${base()}/${gameId}/guests`, { enabled: true }).expect(403)).body.code).toBe('ADMIN_ONLY');
      await withConfig({ features: { quickGuests: false } }, async () => {
        const off = await api(app, admin).post(`${base()}/${gameId}/guests`, { enabled: true }).expect(400);
        expect(off.body.code).toBe('FEATURE_DISABLED');
      });

      const on = (await api(app, admin).post(`${base()}/${gameId}/guests`, { enabled: true }).expect(200)).body;
      expect(on.guestsEnabled).toBe(true);
      expect(on.joinUrl).toMatch(/^https?:\/\/[^/]+\/q\/[A-HJKMNP-Z2-9]{8}$/);
      code = on.joinUrl.split('/q/')[1];
      // Members see the link too (to show the QR), and enabling again keeps the code.
      expect((await state(gameId, sara)).body.joinUrl).toBe(on.joinUrl);
      expect((await api(app, admin).post(`${base()}/${gameId}/guests`, { enabled: true }).expect(200)).body.joinUrl).toBe(on.joinUrl);

      const preview = (await api(app).get(`/v1/public/quick/${code.toLowerCase()}`).expect(200)).body;
      expect(preview).toEqual({
        gameId,
        status: 'LOBBY',
        packName: `Test ${classicSlug}`,
        hostNickname: 'Admir',
        playersCount: 1,
        joinable: true,
      });
      await api(app).get('/v1/public/quick/ZZZZ9999').expect(404);
      // Joining needs an account (the web page creates an anonymous one first).
      await api(app).post(`/v1/quick-guest/${code}/join`, { nickname: 'Niko' }).expect(401);
    });

    it('a guest joins with a nickname: taken / banned / too short are rejected; re-join is idempotent', async () => {
      const join = (u: TestUser, nickname: string, expectStatus = 200) =>
        api(app, u).post(`/v1/quick-guest/${code}/join`, { nickname }).expect(expectStatus);

      await join(g1, 'x', 400);
      // Same as a group member's nickname (case-insensitive).
      expect((await join(g1, ' sara ', 409)).body.code).toBe('NICKNAME_TAKEN');
      expect((await join(g1, `Mr ${bannedWord.toUpperCase()}`, 400)).body.code).toBe('TEXT_NOT_ALLOWED');
      await api(app, g1).post('/v1/quick-guest/ZZZZ9999/join', { nickname: 'Gost' }).expect(404);
      // Not in the game yet → the game does not exist for them.
      await guestState(gameId, g1, 404);

      const joined = (await join(g1, '  Gost ')).body;
      expect(joined).toMatchObject({
        id: gameId,
        status: 'LOBBY',
        mode: 'CLASSIC',
        me: { userId: g1.userId, nickname: 'Gost' },
        removed: false,
        canControl: false,
        inviteUrl: null,
        host: { nickname: 'Admir' },
        playersCount: 2,
        guestIds: [g1.userId],
        current: null,
        summary: null,
      });
      expect(joined.players).toEqual(expect.arrayContaining([{ userId: g1.userId, nickname: 'Gost', avatarUrl: null }]));
      // Nothing about the group itself.
      expect(joined).not.toHaveProperty('groupId');
      expect(joined).not.toHaveProperty('joinUrl');
      expect(JSON.stringify(joined)).not.toContain(inviteCode);

      // Idempotent (the nickname of the first join stays).
      expect((await join(g1, 'Drugo ime')).body.me.nickname).toBe('Gost');
      expect(await prisma.quickGamePlayer.count({ where: { gameId, guestNickname: { not: null } } })).toBe(1);
      expect(await prisma.groupMember.count({ where: { groupId, userId: g1.userId } })).toBe(0);

      expect((await join(g2, 'GOST', 409)).body.code).toBe('NICKNAME_TAKEN');
      await withConfig({ limits: { quickMaxGuests: 1 } }, async () => {
        expect((await join(g2, 'Drugi', 409)).body.code).toBe('QUICK_GAME_FULL');
        expect((await api(app).get(`/v1/public/quick/${code}`).expect(200)).body).toMatchObject({ joinable: false, reason: 'FULL' });
      });

      // Host closes the link: the guest who is in stays, new ones are blocked.
      const off = (await api(app, admin).post(`${base()}/${gameId}/guests`, { enabled: false }).expect(200)).body;
      expect(off).toMatchObject({ guestsEnabled: false, joinUrl: null, playersCount: 2, guestIds: [g1.userId] });
      expect((await join(g2, 'Drugi', 409)).body.code).toBe('QUICK_GUESTS_OFF');
      expect((await api(app).get(`/v1/public/quick/${code}`).expect(200)).body).toMatchObject({ joinable: false, reason: 'GUESTS_OFF' });
      expect((await guestState(gameId, g1)).body.removed).toBe(false);

      const again = (await api(app, admin).post(`${base()}/${gameId}/guests`, { enabled: true }).expect(200)).body;
      expect(again.joinUrl.endsWith(`/q/${code}`)).toBe(true);
      expect((await join(g2, 'Drugi')).body.playersCount).toBe(3);

      const members = (await state(gameId, sara)).body;
      expect(members.players.map((p: { nickname: string }) => p.nickname)).toEqual(['Admir', 'Gost', 'Drugi']);
      expect(members.guestIds).toEqual([g1.userId, g2.userId]);
    });

    it('a guest gets nothing of the group outside the game', async () => {
      for (const url of [
        `/v1/groups/${groupId}`,
        `/v1/groups/${groupId}/today`,
        `/v1/groups/${groupId}/history`,
        base(),
        `${base()}/${gameId}`,
      ]) {
        const res = await api(app, g1).get(url);
        expect([403, 404], url).toContain(res.status);
      }
      const res = await api(app, g1).post(`${base()}/${gameId}/join`);
      expect([403, 404]).toContain(res.status);
      expect((await api(app, g1).get('/v1/groups').expect(200)).body).toEqual(expect.not.arrayContaining([expect.objectContaining({ id: groupId })]));
    });

    it('guests are in the options, vote without coins, and the question closes when members + guests all voted', async () => {
      const started = (await api(app, admin).post(`${base()}/${gameId}/start`).expect(200)).body;
      expect(started).toMatchObject({ status: 'PLAYING', playersCount: 3 });
      const q1 = started.current;
      expect(q1).toMatchObject({ type: 'PICK_ONE', eligibleCount: 3 });
      // "Who of us": the players in the room, guests included.
      expect(q1.options.map((o: Opt) => o.label).sort()).toEqual(['Admir', 'Drugi', 'Gost']);

      const before = (await guestState(gameId, g1)).body;
      expect(before.current).toMatchObject({ id: q1.id, status: 'OPEN', results: null, myAnswer: null });
      // The group route still rejects the guest.
      const viaGroup = await api(app, g1).post(`/v1/groups/${groupId}/questions/${q1.id}/answer`, { choice: [admin.userId] });
      expect([403, 404]).toContain(viaGroup.status);
      await guestVote(gameId, g1, randomUUID(), admin.userId, 404);
      await guestVote(gameId, g1, q1.id, 'nope', 400);

      const voted = (await guestVote(gameId, g1, q1.id, admin.userId)).body;
      expect(voted.current).toMatchObject({ status: 'OPEN', myAnswer: [admin.userId] });
      expect(voted.current.results.totalVotes).toBe(1);
      expect(voted.current.results.options.find((o: { key: string }) => o.key === admin.userId).voters).toEqual([
        { userId: g1.userId, nickname: 'Gost', avatarUrl: null },
      ]);
      expect(voted.current.coinsEarned).toBeUndefined();
      expect((await guestVote(gameId, g1, q1.id, admin.userId, 409)).body.code).toBe('ALREADY_ANSWERED');
      // No coins, no ledger rows for the guest.
      expect((await prisma.user.findUniqueOrThrow({ where: { id: g1.userId } })).coinBalance).toBe(0);
      expect(await prisma.coinTransaction.count({ where: { userId: g1.userId } })).toBe(0);

      // The other guest has not voted → still open, and they see no results yet.
      const adminVote = (await vote(admin, q1.id, g1.userId)).body;
      expect(adminVote.status).toBe('OPEN');
      expect(adminVote.results.notAnswered).toEqual([{ userId: g2.userId, nickname: 'Drugi', avatarUrl: null }]);
      expect((await guestState(gameId, g2)).body.current.results).toBeNull();

      const closed = (await guestVote(gameId, g2, q1.id, g1.userId)).body;
      expect(closed.current).toMatchObject({ status: 'CLOSED', answersCount: 3 });
      expect(closed.current.results.winnerKeys).toEqual([g1.userId]);
      expect(closed.answeredCount).toBe(3);
      // Members see the guest by nickname in the results.
      const forMember = (await state(gameId, sara)).body.current;
      expect(forMember.results.options.find((o: { key: string }) => o.key === g1.userId).voters.map((v: { nickname: string }) => v.nickname).sort()).toEqual([
        'Admir',
        'Drugi',
      ]);
    });

    it('the host removes a guest: they stop counting, cannot vote, and the open question closes if everyone else voted', async () => {
      const q2 = (await api(app, admin).post(`${base()}/${gameId}/next`).expect(200)).body.current;
      await vote(admin, q2.id, g1.userId);
      expect((await guestVote(gameId, g1, q2.id, admin.userId)).body.current.status).toBe('OPEN');

      expect((await api(app, sara).delete(`${base()}/${gameId}/players/${g2.userId}`).expect(403)).body.code).toBe('ADMIN_ONLY');
      // Only guests can be removed.
      expect((await api(app, admin).delete(`${base()}/${gameId}/players/${admin.userId}`).expect(409)).body.code).toBe('INVALID_STATE');
      await api(app, admin).delete(`${base()}/${gameId}/players/${sara.userId}`).expect(404);

      const removed = (await api(app, admin).delete(`${base()}/${gameId}/players/${g2.userId}`).expect(200)).body;
      expect(removed).toMatchObject({ playersCount: 2, guestIds: [g1.userId], current: { id: q2.id, status: 'CLOSED', eligibleCount: 2 } });
      await api(app, admin).delete(`${base()}/${gameId}/players/${g2.userId}`).expect(200);

      const gone = (await guestState(gameId, g2)).body;
      expect(gone).toMatchObject({ removed: true, current: null, summary: null, players: [], inviteUrl: null });
      const q3 = (await api(app, admin).post(`${base()}/${gameId}/next`).expect(200)).body.current;
      expect((await guestVote(gameId, g2, q3.id, admin.userId, 403)).body.code).toBe('NOT_A_MEMBER');
      expect((await api(app, g2).post(`/v1/quick-guest/${code}/join`, { nickname: 'Opet' }).expect(409)).body.code).toBe('QUICK_GUESTS_OFF');
      // Removed guests are no longer options.
      expect(q3.options.map((o: Opt) => o.label).sort()).toEqual(['Admir', 'Gost']);

      // Members + remaining guest vote → closes.
      await vote(admin, q3.id, g1.userId);
      expect((await guestVote(gameId, g1, q3.id, admin.userId)).body.current.status).toBe('CLOSED');
    });

    it('the guest sees the summary and the group invite link once the game is finished', async () => {
      const ended = (await api(app, admin).post(`${base()}/${gameId}/end`).expect(200)).body;
      expect(ended.status).toBe('FINISHED');
      expect(ended.summary.answersByPlayer.map((a: { member: { nickname: string } }) => a.member.nickname)).toEqual(
        expect.arrayContaining(['Admir', 'Gost']),
      );
      expect(ended.guestsEnabled).toBe(false);

      const done = (await guestState(gameId, g1)).body;
      expect(done).toMatchObject({ status: 'FINISHED', current: null, removed: false, me: { nickname: 'Gost' } });
      expect(done.summary.questions).toHaveLength(3);
      expect(done.summary.mostPicked.member).toMatchObject({ userId: g1.userId, nickname: 'Gost' });
      expect(done.inviteUrl).toContain(`/${inviteCode}`);
      expect(done).not.toHaveProperty('joinUrl');

      expect((await api(app).get(`/v1/public/quick/${code}`).expect(200)).body).toMatchObject({ joinable: false, reason: 'ENDED' });
      expect((await api(app, g3).post(`/v1/quick-guest/${code}/join`, { nickname: 'Kasni' }).expect(409)).body.code).toBe('QUICK_GUESTS_OFF');
      expect((await api(app, admin).post(`${base()}/${gameId}/guests`, { enabled: false }).expect(409)).body.code).toBe('INVALID_STATE');

      // Guests never became members and leave no trace in the group's own stats.
      expect(await prisma.groupMember.count({ where: { groupId } })).toBe(3);
      const group = (await api(app, admin).get(`/v1/groups/${groupId}`).expect(200)).body;
      expect(group.memberCount).toBe(3);
      expect(JSON.stringify(group)).not.toContain('Gost');
    });

    it('a group member who opens the link joins as a normal player; 18+ packs take no guests', async () => {
      const created = (await api(app, admin).post(base(), { packSlug: classicSlug, questionCount: 5 }).expect(200)).body;
      const on = (await api(app, admin).post(`${base()}/${created.id}/guests`, { enabled: true }).expect(200)).body;
      const newCode = on.joinUrl.split('/q/')[1] as string;
      expect(newCode).not.toBe(code);
      const asMember = (await api(app, mirza).post(`/v1/quick-guest/${newCode}/join`, { nickname: 'Whatever' }).expect(200)).body;
      expect(asMember).toMatchObject({ me: { userId: mirza.userId, nickname: 'Mirza' }, guestIds: [], playersCount: 2 });
      const row = await prisma.quickGamePlayer.findUniqueOrThrow({ where: { gameId_userId: { gameId: created.id, userId: mirza.userId } } });
      expect(row.guestNickname).toBeNull();
      await api(app, admin).post(`${base()}/${created.id}/end`).expect(200);

      await prisma.group.update({ where: { id: groupId }, data: { allowAdult: true } });
      const adult = (await api(app, admin).post(base(), { packSlug: adultSlug, questionCount: 5 }).expect(200)).body;
      expect((await api(app, admin).post(`${base()}/${adult.id}/guests`, { enabled: true }).expect(409)).body.code).toBe('QUICK_GUESTS_OFF');
      await api(app, admin).post(`${base()}/${adult.id}/end`).expect(200);
    });
  });
});
