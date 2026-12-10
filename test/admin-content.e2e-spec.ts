import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { hashPassword } from '../src/admin/core/password.js';
import { BroadcastsService } from '../src/admin/ops/broadcasts.service.js';
import { api, createTestApp, signUp, type TestUser } from './helpers.js';

const TZ = 'Europe/Sarajevo';
const PIN_DATE = '2099-01-01';

/** Faza 4: admin content (sections, packs, questions, import/export, pinned, banned words) + ops (config, broadcasts). */
describe('Admin content + ops (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const tag = randomUUID().slice(0, 8);
  const admin = { email: `content-admin-${tag}@test.local`, password: 'content-admin-pw-1' };
  const editor = { email: `content-editor-${tag}@test.local`, password: 'content-editor-pw-1' };
  let adminToken: string;
  let editorToken: string;
  let sectionId: string;
  let packId: string;
  let otherPackId: string | undefined;
  const questionIds: Record<string, string> = {};
  const broadcastIds: string[] = [];
  const users: TestUser[] = [];
  let groupId: string | undefined;
  let bannedWordId: string | undefined;
  let originalPackOrder: { id: string; order: number }[] = [];
  let originalSectionOrder: { id: string; order: number }[] = [];
  let originalPricesRow: { value: unknown } | null = null;

  const as = (token: string) => {
    const server = () => request(app.getHttpServer());
    const auth = { Authorization: `Bearer ${token}` };
    return {
      get: (url: string) => server().get(url).set(auth),
      post: (url: string, body?: object) => server().post(url).set(auth).send(body ?? {}),
      patch: (url: string, body?: object) => server().patch(url).set(auth).send(body ?? {}),
      put: (url: string, body?: object) => server().put(url).set(auth).send(body ?? {}),
      delete: (url: string) => server().delete(url).set(auth),
    };
  };
  const adm = () => as(adminToken);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await prisma.adminUser.createMany({
      data: [
        { email: admin.email, role: 'ADMIN', passwordHash: await hashPassword(admin.password) },
        { email: editor.email, role: 'CONTENT', passwordHash: await hashPassword(editor.password) },
      ],
    });
    const login = (body: object) => request(app.getHttpServer()).post('/v1/admin/auth/login').send(body).expect(200);
    adminToken = (await login(admin)).body.accessToken;
    editorToken = (await login(editor)).body.accessToken;
    originalPackOrder = await prisma.pack.findMany({ select: { id: true, order: true } });
    originalSectionOrder = await prisma.packSection.findMany({ select: { id: true, order: true } });
    originalPricesRow = await prisma.appConfig.findUnique({ where: { key: 'prices' }, select: { value: true } });
  });

  afterAll(async () => {
    // Content created here (cascade removes the templates), restored orders, config, broadcasts, users.
    await prisma.questionTemplate.updateMany({ where: { pinnedFor: new Date(`${PIN_DATE}T00:00:00Z`) }, data: { pinnedFor: null } });
    const packs = [packId, otherPackId].filter((id): id is string => !!id);
    await prisma.pack.deleteMany({ where: { id: { in: packs } } });
    if (sectionId) await prisma.packSection.deleteMany({ where: { id: sectionId } });
    for (const p of originalPackOrder) await prisma.pack.updateMany({ where: { id: p.id }, data: { order: p.order } });
    for (const s of originalSectionOrder) await prisma.packSection.updateMany({ where: { id: s.id }, data: { order: s.order } });
    if (originalPricesRow) {
      await prisma.appConfig.upsert({
        where: { key: 'prices' },
        create: { key: 'prices', value: originalPricesRow.value as object },
        update: { value: originalPricesRow.value as object },
      });
    } else {
      await prisma.appConfig.deleteMany({ where: { key: 'prices' } });
    }
    await prisma.bannedWord.deleteMany({ where: { word: { startsWith: `spilltest${tag}` } } });
    await prisma.broadcast.deleteMany({ where: { id: { in: broadcastIds } } });
    if (groupId) await prisma.group.deleteMany({ where: { id: groupId } });
    await prisma.user.deleteMany({ where: { id: { in: users.map((u) => u.userId) } } });
    const admins = await prisma.adminUser.findMany({ where: { email: { in: [admin.email, editor.email] } } });
    await prisma.auditLog.deleteMany({ where: { adminId: { in: admins.map((a) => a.id) } } });
    await prisma.adminUser.deleteMany({ where: { id: { in: admins.map((a) => a.id) } } });
    await app.close();
  });

  it('sections: create, update, list', async () => {
    const created = await adm()
      .post('/v1/admin/pack-sections', { key: `test-${tag}`, name: { en: 'Test section', bs: 'Test sekcija' }, emoji: '🧪' })
      .expect(201);
    sectionId = created.body.id;
    expect(created.body).toMatchObject({ key: `test-${tag}`, packsCount: 0, isActive: true });
    const dup = await adm().post('/v1/admin/pack-sections', { key: `test-${tag}`, name: { en: 'Again' } }).expect(409);
    expect(dup.body.code).toBe('ALREADY_EXISTS');
    await adm().patch(`/v1/admin/pack-sections/${sectionId}`, { emoji: '🧫' }).expect(200);
    const list = await adm().get('/v1/admin/pack-sections').expect(200);
    expect(list.body.items.find((s: { id: string }) => s.id === sectionId)).toMatchObject({ emoji: '🧫' });
  });

  it('packs: create, detail, list with stats (revenue only for finance roles)', async () => {
    const res = await adm()
      .post('/v1/admin/packs', {
        slug: `test-pack-${tag}`,
        sectionId,
        name: { en: 'Test pack', bs: 'Test paket' },
        subtitle: { en: 'Only for tests', bs: '' },
        examples: { en: ['One', 'Two', 'Three'] },
        emoji: '🧪',
        color: ['#FF4F4F', '#FF9A3D'],
        priceCoins: 4000,
      })
      .expect(201);
    packId = res.body.id;
    expect(res.body).toMatchObject({
      slug: `test-pack-${tag}`,
      isActive: false,
      isSystem: false,
      subtitle: { en: 'Only for tests' },
      section: { id: sectionId },
      stats: { questions: { active: 0, total: 0 }, unlocks: { total: 0 }, revenueUsd: 0 },
    });
    expect(res.body.subtitle.bs).toBeUndefined();

    const page = await adm().get(`/v1/admin/packs?sectionId=${sectionId}`).expect(200);
    expect(page.body).toMatchObject({ total: 1, items: [{ id: packId, priceCoins: 4000 }] });
    const asEditor = await as(editorToken).get(`/v1/admin/packs/${packId}`).expect(200);
    expect(asEditor.body.stats.revenueUsd).toBeNull();

    const daily = await prisma.pack.findUniqueOrThrow({ where: { slug: 'daily' } });
    const locked = await adm().patch(`/v1/admin/packs/${daily.id}`, { priceCoins: 1 }).expect(409);
    expect(locked.body.code).toBe('INVALID_STATE');
    expect((await adm().delete(`/v1/admin/packs/${daily.id}`).expect(409)).body.code).toBe('INVALID_STATE');
  });

  it('questions: valid ones per type are created, invalid ones rejected with issues', async () => {
    const q = (type: string, en: string, extra: object = {}) =>
      adm().post(`/v1/admin/packs/${packId}/questions`, { type, text: { en, bs: `${en} (bs)` }, ...extra });
    const opt = (key: string) => ({ key, emoji: '⭐', label: { en: key, bs: key } });

    const valid: [string, string, object?][] = [
      ['PICK_ONE', 'Who would win a staring contest?'],
      ['YES_NO', 'Have you ever eaten cake for breakfast?', { isAnonymous: true }],
      ['OPTIONS', 'Best snack?', { options: [opt('chips'), opt('nuts'), opt('fruit')] }],
      ['WOULD_YOU_RATHER', 'Fly or be invisible?', { options: [opt('fly'), opt('invisible')] }],
      ['PREDICT', '{X} finds a wallet. What next?', { options: [opt('keep'), opt('return')] }],
      ['DUEL_1V1', '{A} vs {B}: who wins at darts?'],
      ['TEAMS', 'Team cats vs team dogs', { options: [opt('cats'), opt('dogs')], minMembers: 4 }],
      ['TEAM_2V2', 'Which duo bakes the best cake?', { minMembers: 4 }],
    ];
    for (const [type, text, extra] of valid) {
      const res = await q(type, text, extra).expect(201);
      questionIds[type] = res.body.id;
    }
    const yesNo = await adm().get(`/v1/admin/questions/${questionIds.YES_NO}`).expect(200);
    expect(yesNo.body.options.map((o: { key: string }) => o.key)).toEqual(['yes', 'no']); // default Yes / No
    expect(yesNo.body.weight).toBe(1);
    expect((await adm().get(`/v1/admin/questions/${questionIds.PICK_ONE}`).expect(200)).body).toMatchObject({ weight: 3, options: null });

    const invalid: [string, string, object?][] = [
      ['WOULD_YOU_RATHER', 'Three ways?', { options: [opt('a'), opt('b'), opt('c')] }],
      ['OPTIONS', 'Only one?', { options: [opt('a')] }],
      ['PREDICT', 'Nobody in particular. What next?', { options: [opt('a'), opt('b')] }],
      ['DUEL_1V1', '{A} vs nobody?'],
      ['TEAMS', 'Small teams', { options: [opt('a'), opt('b')], minMembers: 3 }],
      ['TEAM_2V2', 'Small duos', { minMembers: 3 }],
      ['PICK_ONE', 'Who, with options?', { options: [opt('a'), opt('b')] }],
      ['PICK_ONE', 'Who is {X}?'],
    ];
    for (const [type, text, extra] of invalid) {
      const res = await q(type, text, extra).expect(400);
      expect(res.body.code).toBe('INVALID_CHOICE');
      expect(res.body.issues.length).toBeGreaterThan(0);
    }
    expect((await q('PICK_ONE', 'who would win a STARING contest?').expect(409)).body.code).toBe('ALREADY_EXISTS');

    const options = await adm().get(`/v1/admin/packs/${packId}/questions?type=OPTIONS`).expect(200);
    expect(options.body).toMatchObject({ total: 1, items: [{ id: questionIds.OPTIONS }] });
    await adm().patch(`/v1/admin/questions/${questionIds.WOULD_YOU_RATHER}`, { options: [opt('a'), opt('b'), opt('c')] }).expect(400);
    const edited = await adm().patch(`/v1/admin/questions/${questionIds.PICK_ONE}`, { text: { en: 'Who would win a staring contest? 👀' } }).expect(200);
    expect(edited.body.text.en).toContain('👀');
  });

  it('preview renders a template with made-up members per locale', async () => {
    const duel = await adm()
      .post('/v1/admin/questions/preview', { template: { type: 'DUEL_1V1', text: { en: '{A} vs {B}: arm wrestling?', bs: '{A} protiv {B}: obaranje ruku?' } } })
      .expect(200);
    expect(duel.body.issues).toEqual([]);
    expect(duel.body.locales.en.text).not.toContain('{A}');
    expect(duel.body.locales.bs.text).toContain('protiv');
    expect(duel.body.locales.en.options).toHaveLength(2);
    expect(duel.body.members).toEqual(expect.arrayContaining([duel.body.locales.en.options[0].label]));

    const broken = await adm()
      .post('/v1/admin/questions/preview', { template: { type: 'PREDICT', text: { en: 'No placeholder here' }, options: [] } })
      .expect(200);
    expect(broken.body.issues.length).toBeGreaterThan(0);
    expect(broken.body.locales).toBeNull();
  });

  it('CSV import: dry run reports row errors, then a clean file is imported (duplicates skipped)', async () => {
    const header = 'type,text_en,text_bs,options,isAnonymous,minMembers,ageRating,weight';
    const bad = [
      header,
      'PICK_ONE,"Who would sing karaoke first, no matter what?",Ko bi prvi pjevao karaoke?,,false,3,ALL,',
      'NOT_A_TYPE,Broken row,,,,,,',
      'OPTIONS,Coffee or tea?,Kafa ili čaj?,{not json},,,,',
    ].join('\n');
    const dry = await adm().post(`/v1/admin/packs/${packId}/questions/import`, { format: 'csv', content: bad, dryRun: true }).expect(200);
    expect(dry.body).toMatchObject({ dryRun: true, total: 3, valid: 1, created: 0 });
    expect([...new Set(dry.body.errors.map((e: { row: number }) => e.row))]).toEqual([2, 3]);
    const refused = await adm().post(`/v1/admin/packs/${packId}/questions/import`, { format: 'csv', content: bad, dryRun: false }).expect(400);
    expect(refused.body.code).toBe('IMPORT_INVALID');

    const options = JSON.stringify([
      { key: 'coffee', emoji: '☕', label: { en: 'Coffee', bs: 'Kafa' } },
      { key: 'tea', emoji: '🍵', label: { en: 'Tea', bs: 'Čaj' } },
    ]).replace(/"/g, '""');
    const good = [
      header,
      'PICK_ONE,"Who would sing karaoke first, no matter what?",Ko bi prvi pjevao karaoke?,,false,3,ALL,',
      `OPTIONS,Coffee or tea?,Kafa ili čaj?,"${options}",true,,ALL,1.5`,
      'PICK_ONE,Who would win a staring contest? 👀,,,,,,', // already in the pack
    ].join('\r\n');
    const ok = await adm().post(`/v1/admin/packs/${packId}/questions/import`, { format: 'csv', content: good, dryRun: false }).expect(200);
    expect(ok.body).toMatchObject({ dryRun: false, total: 3, valid: 3, duplicates: 1, created: 2, errors: [] });
    const list = await adm().get(`/v1/admin/packs/${packId}/questions?q=coffee`).expect(200);
    expect(list.body.items[0]).toMatchObject({ type: 'OPTIONS', isAnonymous: true, weight: 1.5 });
    expect(list.body.items[0].options).toHaveLength(2);
  });

  it('export (CSV + JSON) round-trips through import as duplicates', async () => {
    const csv = await adm().get(`/v1/admin/packs/${packId}/questions/export?format=csv`).expect(200);
    expect(csv.body.filename).toMatch(/^test-pack-.*\.csv$/);
    expect(csv.body.content.split('\r\n')[0]).toBe('type,text_en,text_bs,options,isAnonymous,minMembers,ageRating,weight,tone');
    expect(csv.body.count).toBe(10);
    const again = await adm()
      .post(`/v1/admin/packs/${packId}/questions/import`, { format: 'csv', content: csv.body.content, dryRun: true })
      .expect(200);
    expect(again.body).toMatchObject({ total: 10, valid: 10, duplicates: 10, errors: [] });

    const json = await adm().get(`/v1/admin/packs/${packId}/questions/export?format=json`).expect(200);
    const questions = JSON.parse(json.body.content);
    expect(questions).toHaveLength(10);
    const back = await adm()
      .post(`/v1/admin/packs/${packId}/questions/import`, { format: 'json', content: json.body.content, dryRun: true })
      .expect(200);
    expect(back.body).toMatchObject({ valid: 10, duplicates: 10, errors: [] });
  });

  it('bulk actions + reorder', async () => {
    const off = await adm()
      .post('/v1/admin/questions/bulk', { ids: [questionIds.TEAMS, questionIds.TEAM_2V2], action: 'deactivate' })
      .expect(200);
    expect(off.body.updated).toBe(2);
    const inactive = await adm().get(`/v1/admin/packs/${packId}/questions?active=false`).expect(200);
    expect(inactive.body.total).toBe(2);
    expect((await adm().get(`/v1/admin/packs/${packId}`).expect(200)).body.stats.questions).toEqual({ active: 8, total: 10 });

    const other = await adm().post('/v1/admin/packs', { slug: `test-pack-2-${tag}`, name: { en: 'Second test pack' } }).expect(201);
    otherPackId = other.body.id;
    await adm().post('/v1/admin/questions/bulk', { ids: [questionIds.TEAMS], action: 'move', packId: otherPackId }).expect(200);
    expect((await adm().get(`/v1/admin/packs/${otherPackId}/questions`).expect(200)).body.total).toBe(1);

    const reordered = await adm().post('/v1/admin/packs/reorder', { ids: [otherPackId, packId] }).expect(200);
    expect(reordered.body.items.slice(0, 2).map((p: { id: string }) => p.id)).toEqual([otherPackId, packId]);
    const sections = await adm().post('/v1/admin/pack-sections/reorder', { ids: [sectionId] }).expect(200);
    expect(sections.body.items[0].id).toBe(sectionId);

    expect((await adm().delete(`/v1/admin/packs/${otherPackId}`).expect(200)).body.result).toBe('DELETED');
    otherPackId = undefined;
  });

  it('pinned question of the day: set, replace, delete', async () => {
    const pin = await adm().put(`/v1/admin/pinned/${PIN_DATE}`, { templateId: questionIds.PICK_ONE }).expect(200);
    expect(pin.body).toMatchObject({ date: PIN_DATE, question: { id: questionIds.PICK_ONE, packId } });
    await adm().put(`/v1/admin/pinned/${PIN_DATE}`, { templateId: questionIds.DUEL_1V1 }).expect(200);
    const list = await adm().get(`/v1/admin/pinned?from=${PIN_DATE}&to=2099-01-31`).expect(200);
    expect(list.body.items).toEqual([expect.objectContaining({ date: PIN_DATE, question: expect.objectContaining({ id: questionIds.DUEL_1V1 }) })]);
    expect((await adm().get(`/v1/admin/questions/${questionIds.PICK_ONE}`).expect(200)).body.pinnedFor).toBeNull();
    const inactive = await adm().put(`/v1/admin/pinned/${PIN_DATE}`, { templateId: questionIds.TEAM_2V2 }).expect(409);
    expect(inactive.body.code).toBe('INVALID_STATE');
    await adm().delete(`/v1/admin/pinned/${PIN_DATE}`).expect(200);
    await adm().delete(`/v1/admin/pinned/${PIN_DATE}`).expect(404);
  });

  it('banned word: added lower-case once, then blocks an own question in the app', async () => {
    const word = `spilltest${tag}`;
    const add = await adm().post('/v1/admin/banned-words', { locale: 'bs', words: [word.toUpperCase(), ` ${word} `] }).expect(200);
    expect(add.body.added).toBe(1);
    expect(add.body.items).toEqual([expect.objectContaining({ word, locale: 'bs' })]);
    bannedWordId = add.body.items[0].id;
    expect((await adm().post('/v1/admin/banned-words', { locale: 'bs', words: [word] }).expect(200)).body.added).toBe(0);
    expect((await adm().get(`/v1/admin/banned-words?locale=bs&q=${word}`).expect(200)).body.items).toHaveLength(1);

    users.push(...(await Promise.all([signUp(app), signUp(app), signUp(app)])));
    const [owner, a, b] = users as [TestUser, TestUser, TestUser];
    const g = await api(app, owner).post('/v1/groups', { name: 'Zabranjeno', nickname: 'Vlasnik', dailyTime: '09:00', timezone: TZ }).expect(201);
    groupId = g.body.id as string;
    await api(app, a).post('/v1/groups/join', { inviteCode: g.body.inviteCode, nickname: 'Ana' }).expect(200);
    await api(app, b).post('/v1/groups/join', { inviteCode: g.body.inviteCode, nickname: 'Bane' }).expect(200);
    await api(app, owner).post('/v1/promo/redeem', { code: 'SPILLIT-COINS' }).expect(200);

    const rejected = await api(app, owner)
      .post(`/v1/groups/${groupId}/questions/custom`, {
        kind: 'YES_NO',
        text: `Da li je ${word.toUpperCase()} ok?`,
        idempotencyKey: randomUUID(),
      })
      .expect(400);
    expect(rejected.body.code).toBe('TEXT_NOT_ALLOWED');

    await adm().delete(`/v1/admin/banned-words/${bannedWordId}`).expect(200);
  });

  it('config override is served by /v1/config, invalid values are rejected, reset restores defaults', async () => {
    expect((await as(editorToken).get('/v1/admin/config').expect(403)).body.code).toBe('FORBIDDEN_ROLE');
    const state = await adm().get('/v1/admin/config').expect(200);
    expect(state.body.sections).toContain('prices');
    expect(state.body.defaults.prices.customQuestion).toBe(300);

    const set = await adm().put('/v1/admin/config/prices', { value: { customQuestion: 777 } }).expect(200);
    expect(set.body.effective.prices).toMatchObject({ customQuestion: 777, streakSave: state.body.defaults.prices.streakSave });
    const pub = await request(app.getHttpServer()).get('/v1/config').expect(200);
    expect(pub.body.prices.customQuestion).toBe(777);

    const wrongType = await adm().put('/v1/admin/config/prices', { value: { customQuestion: 'cheap' } }).expect(400);
    expect(wrongType.body.issues[0].path).toBe('prices.customQuestion');
    await adm().put('/v1/admin/config/prices', { value: { notAPrice: 1 } }).expect(400);
    await adm().put('/v1/admin/config/nope', { value: {} }).expect(400);

    const reset = await adm().delete('/v1/admin/config/prices').expect(200);
    expect(reset.body.overrides.find((o: { section: string }) => o.section === 'prices')).toBeUndefined();
    expect((await request(app.getHttpServer()).get('/v1/config').expect(200)).body.prices.customQuestion).toBe(300);
  });

  it('broadcasts: audience preview, send now (sentCount), scheduled ones go out via sendDue', async () => {
    // A long-inactive premium Android user with a (non-Expo, never delivered) push token.
    const target = await signUp(app);
    users.push(target);
    const longAgo = new Date(Date.now() - 400 * 86_400_000);
    await prisma.user.update({ where: { id: target.userId }, data: { isPremium: true, lastSeenAt: longAgo, createdAt: longAgo } });
    await prisma.device.updateMany({ where: { userId: target.userId }, data: { platform: 'ANDROID', pushToken: `test-token-${tag}` } });
    const audience = { premium: true, platform: 'ANDROID', inactiveDays: 365 };

    const preview = await adm().post('/v1/admin/broadcasts/preview-audience', { audience }).expect(200);
    expect(preview.body.count).toBeGreaterThanOrEqual(1);

    const draft = await adm().post('/v1/admin/broadcasts', { title: 'We miss you', body: 'Come back 💛', audience }).expect(201);
    broadcastIds.push(draft.body.id);
    expect(draft.body).toMatchObject({ status: 'DRAFT', sentCount: 0, sentAt: null });
    const sent = await adm().post(`/v1/admin/broadcasts/${draft.body.id}/send-now`).expect(200);
    expect(sent.body).toMatchObject({ status: 'SENT', sentCount: preview.body.count });
    expect((await adm().post(`/v1/admin/broadcasts/${draft.body.id}/send-now`).expect(409)).body.code).toBe('INVALID_STATE');
    expect((await adm().delete(`/v1/admin/broadcasts/${draft.body.id}`).expect(409)).body.code).toBe('INVALID_STATE');

    const scheduledAt = new Date(Date.now() + 2_000).toISOString();
    const scheduled = await adm().post('/v1/admin/broadcasts', { title: 'Later', body: 'Scheduled', audience, scheduledAt }).expect(201);
    broadcastIds.push(scheduled.body.id);
    expect(scheduled.body.status).toBe('SCHEDULED');
    const dueCount = await app.get(BroadcastsService).sendDue(new Date(Date.now() + 10_000));
    expect(dueCount).toBeGreaterThanOrEqual(1);
    const listed = await adm().get('/v1/admin/broadcasts?status=SENT').expect(200);
    expect(listed.body.items.map((b: { id: string }) => b.id)).toEqual(expect.arrayContaining([draft.body.id, scheduled.body.id]));

    const throwaway = await adm().post('/v1/admin/broadcasts', { title: 'Oops', body: 'Never sent' }).expect(201);
    await adm().delete(`/v1/admin/broadcasts/${throwaway.body.id}`).expect(200);
  });

  it('cleanup through the API: an empty section can be deleted only after its pack', async () => {
    expect((await adm().delete(`/v1/admin/pack-sections/${sectionId}`).expect(409)).body.code).toBe('INVALID_STATE');
    expect((await adm().delete(`/v1/admin/packs/${packId}`).expect(200)).body.result).toBe('DELETED');
    await adm().delete(`/v1/admin/pack-sections/${sectionId}`).expect(200);
    const logs = await prisma.auditLog.findMany({ where: { admin: { email: admin.email } }, select: { action: true } });
    expect(logs.map((l) => l.action)).toEqual(
      expect.arrayContaining(['pack.create', 'question.create', 'question.import', 'question.pin', 'config.update', 'broadcast.send', 'pack.delete']),
    );
  });
});
