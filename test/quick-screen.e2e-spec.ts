import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { AppConfigService } from '../src/app-config/app-config.service.js';
import { api, createTestApp, signUp, type TestUser } from './helpers.js';

const TZ = 'Europe/Sarajevo';

/** TV screen of a quick game (PLAN §3.17): GET /v1/public/quick/:code/screen. */
describe('Quick game: TV screen (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let admin: TestUser;
  let sara: TestUser;
  let mirza: TestUser;
  let guest: TestUser;
  let groupId: string;
  let inviteCode: string;
  const suffix = randomUUID().slice(0, 8);
  const openSlug = `test-tv-open-${suffix}`;
  const anonSlug = `test-tv-anon-${suffix}`;
  const hotSlug = `test-tv-hot-${suffix}`;
  const packIds: string[] = [];
  const base = () => `/v1/groups/${groupId}/quick`;
  const screen = (code: string, expectStatus = 200) => api(app).get(`/v1/public/quick/${code}/screen`).expect(expectStatus);
  const vote = (u: TestUser, questionId: string, key: string) =>
    api(app, u).post(`/v1/groups/${groupId}/questions/${questionId}/answer`, { choice: [key] }).expect(200);

  const createPack = async (slug: string, templates: object[]) => {
    const pack = await prisma.pack.create({
      data: {
        slug,
        mode: 'QUICK',
        name: { en: `Test ${slug}`, bs: `Test ${slug}` },
        emoji: '📺',
        priceCoins: 0,
        questionsPerPurchase: 5,
        minMembers: 3,
        ageRating: 'ALL',
        isActive: true,
        templates: { create: templates as never },
      },
    });
    packIds.push(pack.id);
    await prisma.groupPack.create({
      data: { groupId, packId: pack.id, boughtById: admin.userId, paidWith: 'FREE', totalQuestions: 0, remainingQuestions: 0 },
    });
  };

  const withFeatures = async (features: object, run: () => Promise<void>) => {
    const config = app.get(AppConfigService);
    const real = await config.getPublicConfig();
    const spy = vi.spyOn(config, 'getPublicConfig').mockResolvedValue({ ...real, features: { ...real.features, ...features } });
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
      .post('/v1/groups', { name: 'TV ekipa', nickname: 'Admir', dailyTime: '09:00', timezone: TZ })
      .expect(201);
    groupId = g.body.id;
    inviteCode = g.body.inviteCode;
    await api(app, sara).post('/v1/groups/join', { inviteCode, nickname: 'Sara' }).expect(200);
    await api(app, mirza).post('/v1/groups/join', { inviteCode, nickname: 'Mirza' }).expect(200);
    const pick = (slug: string, n: number, extra: object = {}) => ({
      type: 'PICK_ONE' as const,
      text: { en: `${slug} who #${n}?`, bs: `${slug} ko #${n}?` },
      minMembers: 2,
      ...extra,
    });
    await createPack(openSlug, [1, 2, 3].map((n) => pick(openSlug, n)));
    await createPack(anonSlug, [1, 2, 3].map((n) => pick(anonSlug, n, { isAnonymous: true })));
    await createPack(
      hotSlug,
      [1, 2, 3, 4, 5].map((n) => ({
        type: 'PREDICT' as const,
        text: { en: `${hotSlug} #${n}: what does {X} do?` },
        minMembers: 2,
        options: [
          { key: 'a', label: { en: 'This' } },
          { key: 'b', label: { en: 'That' } },
        ],
      })),
    );
    const res = await request(app.getHttpServer())
      .post('/v1/auth/anonymous')
      .send({ installId: randomUUID(), platform: 'WEB', locale: 'en', timezone: TZ })
      .expect(200);
    guest = { userId: res.body.user.id, accessToken: res.body.accessToken, refreshToken: res.body.refreshToken, installId: '' };
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    if (groupId) await prisma.group.delete({ where: { id: groupId } });
    const ids = [admin, sara, mirza, guest].filter(Boolean).map((u) => u.userId);
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    if (packIds.length) await prisma.pack.deleteMany({ where: { id: { in: packIds } } });
    await app.close();
  });

  describe('classic round', () => {
    let gameId: string;
    let code: string;
    let q1: { id: string };

    it('404 until the host opens the guest link and when the feature is off; the host gets screenUrl', async () => {
      const created = (await api(app, admin).post(base(), { packSlug: openSlug, questionCount: 5 }).expect(200)).body;
      gameId = created.id;
      expect(created.screenUrl).toBeNull();

      await withFeatures({ tvScreen: false }, async () => {
        const on = (await api(app, admin).post(`${base()}/${gameId}/guests`, { enabled: true }).expect(200)).body;
        expect(on.joinUrl).toMatch(/\/q\/[A-Z0-9]{8}$/);
        expect(on.screenUrl).toBeNull();
        code = on.joinUrl.split('/q/')[1];
        expect((await screen(code, 404)).body.code).toBe((await screen('ZZZZ9999', 404)).body.code);
      });

      const host = (await api(app, admin).get(`${base()}/${gameId}`).expect(200)).body;
      expect(host.screenUrl).toBe(host.joinUrl.replace('/q/', '/tv/'));
      await screen('ZZZZ9999', 404);

      // Guest link off → the screen is gone, with the same body as an unknown code.
      const off = (await api(app, admin).post(`${base()}/${gameId}/guests`, { enabled: false }).expect(200)).body;
      expect(off.screenUrl).toBeNull();
      const gone = await screen(code, 404);
      expect(gone.body).toEqual((await screen('ZZZZ9999', 404)).body);
      await api(app, admin).post(`${base()}/${gameId}/guests`, { enabled: true }).expect(200);
    });

    it('lobby: players, join link, group and pack — no auth needed; revalidates with an ETag', async () => {
      await api(app, guest).post(`/v1/quick-guest/${code}/join`, { nickname: 'Gost' }).expect(200);
      const res = await screen(code.toLowerCase());
      expect(res.body).toEqual({
        code,
        joinUrl: expect.stringMatching(new RegExp(`/q/${code}$`)),
        status: 'LOBBY',
        mode: 'CLASSIC',
        target: null,
        groupName: 'TV ekipa',
        pack: expect.objectContaining({ slug: openSlug, name: `Test ${openSlug}`, emoji: '📺' }),
        questionCount: 3,
        currentIndex: -1,
        players: [
          { userId: admin.userId, nickname: 'Admir', avatarUrl: null, isGuest: false, answered: false },
          { userId: guest.userId, nickname: 'Gost', avatarUrl: null, isGuest: true, answered: false },
        ],
        playersCount: 2,
        current: null,
        summary: null,
      });
      // Nothing else about the group.
      expect(JSON.stringify(res.body)).not.toContain(inviteCode);
      expect(JSON.stringify(res.body)).not.toContain(groupId);
      expect(JSON.stringify(res.body)).not.toContain('Sara');

      expect(res.headers.etag).toBeTruthy();
      await api(app).get(`/v1/public/quick/${code}/screen`).set('If-None-Match', res.headers.etag).expect(304);
    });

    it('question: text in the group language, answered flags and counts, no results before it closes', async () => {
      const started = (await api(app, admin).post(`${base()}/${gameId}/start`).expect(200)).body;
      q1 = started.current;
      let s = (await screen(code)).body;
      expect(s).toMatchObject({ status: 'PLAYING', currentIndex: 0, joinUrl: expect.any(String), summary: null });
      expect(s.current).toMatchObject({
        id: q1.id,
        status: 'OPEN',
        type: 'PICK_ONE',
        // Group locale (bs), not the fallback en.
        text: expect.stringContaining('ko #'),
        isAnonymous: false,
        multiSelect: false,
        answeredCount: 0,
        expectedCount: 2,
        results: null,
        hotSeatAnswer: null,
      });
      expect(s.current.options.map((o: { label: string }) => o.label).sort()).toEqual(['Admir', 'Gost']);

      await vote(admin, q1.id, guest.userId);
      s = (await screen(code)).body;
      expect(s.current).toMatchObject({ status: 'OPEN', answeredCount: 1, expectedCount: 2, results: null });
      expect(s.players.map((p: { nickname: string; answered: boolean }) => [p.nickname, p.answered])).toEqual([
        ['Admir', true],
        ['Gost', false],
      ]);
      // Nothing hints at the vote itself.
      expect(JSON.stringify(s.current)).not.toContain('voters');
    });

    it('results once the question is closed — the same as the guest results view', async () => {
      const closed = (
        await api(app, guest).post(`/v1/quick-guest/games/${gameId}/questions/${q1.id}/answer`, { choice: [admin.userId] }).expect(200)
      ).body;
      expect(closed.current.status).toBe('CLOSED');
      const s = (await screen(code)).body;
      expect(s.current).toMatchObject({ status: 'CLOSED', answeredCount: 2, expectedCount: 2 });
      expect(s.current.results).toEqual(closed.current.results);
      expect(s.current.results.options.find((o: { key: string }) => o.key === guest.userId).voters).toEqual([
        { userId: admin.userId, nickname: 'Admir', avatarUrl: null },
      ]);
      expect(s.players.every((p: { answered: boolean }) => p.answered)).toBe(true);
    });

    it('summary when the game is finished; the link is gone but the screen stays', async () => {
      const ended = (await api(app, admin).post(`${base()}/${gameId}/end`).expect(200)).body;
      expect(ended).toMatchObject({ status: 'FINISHED', screenUrl: null });
      const guestView = (await api(app, guest).get(`/v1/quick-guest/games/${gameId}`).expect(200)).body;
      const s = (await screen(code)).body;
      expect(s).toMatchObject({ status: 'FINISHED', joinUrl: null, current: null });
      // Same summary as the guest's, in the group's language (the guest reads en).
      const noText = (sum: { questions: { text: string }[] }) => ({ ...sum, questions: sum.questions.map(({ text: _t, ...q }) => q) });
      expect(noText(s.summary)).toEqual(noText(guestView.summary));
      expect(s.summary.questions[0].text).toContain('ko #');
      expect(s.summary.questions).toHaveLength(1);
      expect(JSON.stringify(s)).not.toContain(inviteCode);
    });

    it('a cancelled game shows as CANCELLED', async () => {
      const created = (await api(app, admin).post(base(), { packSlug: openSlug, questionCount: 5 }).expect(200)).body;
      const on = (await api(app, admin).post(`${base()}/${created.id}/guests`, { enabled: true }).expect(200)).body;
      await api(app, admin).post(`${base()}/${created.id}/end`).expect(200);
      expect((await screen(on.joinUrl.split('/q/')[1])).body).toMatchObject({ status: 'CANCELLED', joinUrl: null, current: null, summary: null });
    });
  });

  it('anonymous question: never voters, not even after it closes', async () => {
    const created = (await api(app, admin).post(base(), { packSlug: anonSlug, questionCount: 5 }).expect(200)).body;
    const on = (await api(app, admin).post(`${base()}/${created.id}/guests`, { enabled: true }).expect(200)).body;
    const code = on.joinUrl.split('/q/')[1] as string;
    await api(app, sara).post(`${base()}/${created.id}/join`).expect(200);
    await api(app, mirza).post(`${base()}/${created.id}/join`).expect(200);
    const q = (await api(app, admin).post(`${base()}/${created.id}/start`).expect(200)).body.current;
    expect(q.isAnonymous).toBe(true);
    await vote(admin, q.id, sara.userId);
    await vote(sara, q.id, mirza.userId);

    let s = (await screen(code)).body;
    expect(s.current).toMatchObject({ isAnonymous: true, status: 'OPEN', answeredCount: 2, expectedCount: 3, results: null });
    expect(s.players.filter((p: { answered: boolean }) => p.answered)).toHaveLength(2);

    await vote(mirza, q.id, sara.userId);
    s = (await screen(code)).body;
    expect(s.current).toMatchObject({ status: 'CLOSED', results: { totalVotes: 3, hidden: false, winnerKeys: [sara.userId] } });
    expect(s.current.results.options.find((o: { key: string }) => o.key === sara.userId).votes).toBe(2);
    expect(s.current.results.options.every((o: { voters: unknown[] }) => o.voters.length === 0)).toBe(true);

    const done = (await api(app, admin).post(`${base()}/${created.id}/end`).expect(200)).body;
    expect(done.status).toBe('FINISHED');
    s = (await screen(code)).body;
    expect(s.summary.questions[0]).toMatchObject({ isAnonymous: true, winners: [], winnerLabels: [] });
  });

  it('hot seat: target on the screen, their answer only once closed, knowsBest in the summary', async () => {
    const created = (
      await api(app, admin).post(base(), { packSlug: hotSlug, questionCount: 5, mode: 'HOT_SEAT', targetUserId: sara.userId }).expect(200)
    ).body;
    const on = (await api(app, admin).post(`${base()}/${created.id}/guests`, { enabled: true }).expect(200)).body;
    const code = on.joinUrl.split('/q/')[1] as string;
    const q = (await api(app, admin).post(`${base()}/${created.id}/start`).expect(200)).body.current;

    await vote(sara, q.id, 'a');
    let s = (await screen(code)).body;
    expect(s).toMatchObject({ mode: 'HOT_SEAT', target: { userId: sara.userId, nickname: 'Sara', avatarUrl: null } });
    expect(s.current).toMatchObject({ type: 'PREDICT', status: 'OPEN', results: null, hotSeatAnswer: null });

    await vote(admin, q.id, 'a');
    s = (await screen(code)).body;
    expect(s.current).toMatchObject({ status: 'CLOSED', hotSeatAnswer: ['a'] });
    expect(s.current.results.totalVotes).toBe(2);

    await api(app, admin).post(`${base()}/${created.id}/end`).expect(200);
    s = (await screen(code)).body;
    expect(s.summary.knowsBest).toEqual([{ member: expect.objectContaining({ userId: admin.userId }), matches: 1, total: 1 }]);
  });
});
