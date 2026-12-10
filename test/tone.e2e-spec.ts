import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { vi } from 'vitest';
import { AppConfigService } from '../src/app-config/app-config.service.js';
import { hashPassword } from '../src/admin/core/password.js';
import { DAILY_PACK_SLUG, DAILY_SLOT, DispatchService, bonusSlotKey } from '../src/questions/dispatch.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { addDays, localDate, zonedToUtc } from '../src/common/time.js';
import { api, createTestApp, signUp, type TestUser } from './helpers.js';

const TZ = 'Europe/Sarajevo';
/** Far-future days on which this suite pins its own SPICY template (nothing else lives there). */
const PIN_DAYS = ['2098-06-01', '2098-06-02', '2098-06-03'].map((d) => new Date(`${d}T00:00:00Z`));

/** Group tone (PLAN §5.4): filters the free daily pool (question of the day, pinned, BONUS), admin-only setting, admin content. */
describe('Question tone + group tone (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  const tag = randomUUID().slice(0, 8);
  const admin = { email: `tone-admin-${tag}@test.local`, password: 'tone-admin-pw-1' };
  let adminToken: string;
  let users: TestUser[];
  let groupId: string | undefined;
  const extraGroupIds: string[] = [];
  let packId: string | undefined;
  /** Templates this suite adds to the daily pool. */
  const own: { mild: string[]; spicy: string } = { mild: [], spicy: '' };
  const questionIds: Record<string, string> = {};

  const adm = () => {
    const server = () => request(app.getHttpServer());
    const auth = { Authorization: `Bearer ${adminToken}` };
    return {
      get: (url: string) => server().get(url).set(auth),
      post: (url: string, body?: object) => server().post(url).set(auth).send(body ?? {}),
      patch: (url: string, body?: object) => server().patch(url).set(auth).send(body ?? {}),
    };
  };
  /** 09:01 local on `date`, just after the group's dailyTime. */
  const at = (date: Date) => zonedToUtc(date, '09:01', TZ);
  /** Daily-pool questions (question of the day + bonus) the group got on `forDate`, with their template's tone. */
  const dailyPool = (forDate: Date) =>
    prisma.groupQuestion.findMany({
      where: { groupId, forDate, slotKey: { in: [DAILY_SLOT, bonusSlotKey(1)] } },
      select: { slotKey: true, source: true, templateId: true, template: { select: { tone: true } } },
      orderBy: { slotKey: 'asc' },
    });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    dispatch = app.get(DispatchService);
    users = await Promise.all([signUp(app), signUp(app), signUp(app)]);
    await prisma.adminUser.create({ data: { email: admin.email, role: 'ADMIN', passwordHash: await hashPassword(admin.password) } });
    adminToken = (await request(app.getHttpServer()).post('/v1/admin/auth/login').send(admin).expect(200)).body.accessToken;

    // The dev DB may have no MILD / SPICY templates in the daily pool yet — bring our own.
    const daily = await prisma.pack.findUniqueOrThrow({ where: { slug: DAILY_PACK_SLUG }, select: { id: true } });
    const template = (n: number, tone: 'MILD' | 'SPICY') =>
      prisma.questionTemplate.create({
        data: { packId: daily.id, type: 'PICK_ONE', text: { en: `Tone test ${tag} #${n}`, bs: `Ton test ${tag} #${n}` }, tone, weight: 3 },
        select: { id: true },
      });
    own.mild = [(await template(1, 'MILD')).id, (await template(2, 'MILD')).id];
    own.spicy = (await template(3, 'SPICY')).id;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    // The group first (its questions point at the templates), then the templates and the admin content.
    await prisma.group.deleteMany({ where: { id: { in: [groupId, ...extraGroupIds].filter((id): id is string => !!id) } } });
    await prisma.questionTemplate.deleteMany({ where: { id: { in: [...own.mild, own.spicy].filter(Boolean) } } });
    if (packId) await prisma.pack.deleteMany({ where: { id: packId } });
    await prisma.user.deleteMany({ where: { id: { in: users.map((u) => u.userId) } } });
    const admins = await prisma.adminUser.findMany({ where: { email: admin.email } });
    await prisma.auditLog.deleteMany({ where: { adminId: { in: admins.map((a) => a.id) } } });
    await prisma.adminUser.deleteMany({ where: { id: { in: admins.map((a) => a.id) } } });
    await app.close();
  });

  it('a group starts NORMAL; only the admin can change the tone', async () => {
    const [owner, sara] = users;
    const res = await api(app, owner)
      .post('/v1/groups', { name: 'Ton', nickname: 'Admir', dailyTime: '09:00', timezone: TZ })
      .expect(201);
    groupId = res.body.id;
    expect(res.body.tone).toBe('NORMAL');
    await api(app, sara).post('/v1/groups/join', { inviteCode: res.body.inviteCode, nickname: 'Sara' }).expect(200);

    const denied = await api(app, sara).patch(`/v1/groups/${groupId}`, { tone: 'SPICY' }).expect(403);
    expect(denied.body.code).toBe('ADMIN_ONLY');
    await api(app, owner).patch(`/v1/groups/${groupId}`, { tone: 'HOT' }).expect(400);
    const mild = await api(app, owner).patch(`/v1/groups/${groupId}`, { tone: 'MILD' }).expect(200);
    expect(mild.body.tone).toBe('MILD');
    // Other settings don't reset it, and members see it too.
    expect((await api(app, owner).patch(`/v1/groups/${groupId}`, { name: 'Ton grupe' }).expect(200)).body.tone).toBe('MILD');
    expect((await api(app, sara).get(`/v1/groups/${groupId}`).expect(200)).body.tone).toBe('MILD');

    const detail = await adm().get(`/v1/admin/groups/${groupId}`).expect(200);
    expect(detail.body.group.tone).toBe('MILD');
  });

  it('create accepts a tone', async () => {
    const res = await api(app, users[2])
      .post('/v1/groups', { name: 'Ljuti', nickname: 'Mirza', dailyTime: '09:00', timezone: TZ, tone: 'SPICY' })
      .expect(201);
    extraGroupIds.push(res.body.id);
    expect(res.body.tone).toBe('SPICY');
  });

  it('a MILD group gets only MILD questions of the day — also when the MILD ones run out (repeats, never spicier)', async () => {
    const group = await api(app, users[0]).get(`/v1/groups/${groupId}`).expect(200);
    // Third member → the group becomes active and the first question of the day arrives right away.
    await api(app, users[2]).post('/v1/groups/join', { inviteCode: group.body.inviteCode, nickname: 'Mirza' }).expect(200);
    const today = localDate(TZ);
    const first = await dailyPool(today);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ slotKey: DAILY_SLOT, source: 'DAILY', template: { tone: 'MILD' } });

    // Premium group: the bonus slot comes from the same pool and follows the same tone.
    await prisma.group.update({ where: { id: groupId }, data: { isPremium: true } });
    const mildInPool = await prisma.questionTemplate.count({ where: { pack: { slug: DAILY_PACK_SLUG }, isActive: true, tone: 'MILD' } });
    let used = first.length;
    for (let n = 1; n <= 3; n++) {
      const day = addDays(today, n);
      expect(await dispatch.dispatchGroup(groupId!, at(day))).toBe(2);
      const got = await dailyPool(day);
      expect(got.map((q) => q.slotKey)).toEqual([bonusSlotKey(1), DAILY_SLOT]);
      for (const q of got) expect(q.template?.tone).toBe('MILD');
      used += got.length;
    }
    await prisma.group.update({ where: { id: groupId }, data: { isPremium: false } });
    // 7 MILD questions so far: with fewer MILD templates in the pool (dev DB: only this suite's two) the group went
    // round them again instead of moving on to NORMAL ones.
    expect(used).toBe(7);
    const distinct = await prisma.groupQuestion.findMany({ where: { groupId }, distinct: ['templateId'], select: { templateId: true } });
    expect(distinct.length).toBeLessThanOrEqual(mildInPool);
  });

  it('a pinned question of the day respects the tone; with the feature off nothing is filtered', async () => {
    const pin = (day: Date) => prisma.questionTemplate.update({ where: { id: own.spicy }, data: { pinnedFor: day } });
    const [mildDay, offDay, spicyDay] = PIN_DAYS as [Date, Date, Date];

    // MILD group + SPICY pin → the pin is skipped, an ordinary MILD question of the day instead.
    await pin(mildDay);
    expect(await dispatch.dispatchGroup(groupId!, at(mildDay))).toBe(1);
    expect((await dailyPool(mildDay))[0]).toMatchObject({ slotKey: DAILY_SLOT, source: 'DAILY', template: { tone: 'MILD' } });

    // features.groupTone = false → as before the feature: the pin wins whatever its tone.
    const config = app.get(AppConfigService);
    const real = await config.getPublicConfig();
    const spy = vi.spyOn(config, 'getPublicConfig').mockResolvedValue({ ...real, features: { ...real.features, groupTone: false } });
    await pin(offDay);
    expect(await dispatch.dispatchGroup(groupId!, at(offDay))).toBe(1);
    expect((await dailyPool(offDay))[0]).toMatchObject({ source: 'PINNED', templateId: own.spicy });
    spy.mockRestore();

    // SPICY group → everything is allowed, the SPICY pin included.
    expect((await api(app, users[0]).patch(`/v1/groups/${groupId}`, { tone: 'SPICY' }).expect(200)).body.tone).toBe('SPICY');
    await pin(spicyDay);
    expect(await dispatch.dispatchGroup(groupId!, at(spicyDay))).toBe(1);
    expect((await dailyPool(spicyDay))[0]).toMatchObject({ source: 'PINNED', templateId: own.spicy });
    await prisma.questionTemplate.update({ where: { id: own.spicy }, data: { pinnedFor: null } });
  });

  it('admin: question create / update / filter by tone', async () => {
    const pack = await adm()
      .post('/v1/admin/packs', { slug: `tone-pack-${tag}`, name: { en: 'Tone pack', bs: 'Ton paket' } })
      .expect(201);
    packId = pack.body.id;
    const q = (en: string, extra: object = {}) =>
      adm().post(`/v1/admin/packs/${packId}/questions`, { type: 'PICK_ONE', text: { en, bs: `${en} (bs)` }, ...extra });

    const plain = await q('Who is always on time?').expect(201);
    expect(plain.body.tone).toBe('NORMAL'); // default
    const spicy = await q('Who has the worst taste in music?', { tone: 'SPICY' }).expect(201);
    expect(spicy.body.tone).toBe('SPICY');
    const mild = await q('Who gives the best hugs?', { tone: 'MILD' }).expect(201);
    expect(mild.body.tone).toBe('MILD');
    await q('Who is too hot to handle?', { tone: 'HOT' }).expect(400);
    Object.assign(questionIds, { plain: plain.body.id, spicy: spicy.body.id, mild: mild.body.id });

    const edited = await adm().patch(`/v1/admin/questions/${plain.body.id}`, { tone: 'MILD' }).expect(200);
    expect(edited.body.tone).toBe('MILD');
    // A PATCH without tone leaves it alone.
    expect((await adm().patch(`/v1/admin/questions/${plain.body.id}`, { isAnonymous: true }).expect(200)).body.tone).toBe('MILD');
    expect((await adm().get(`/v1/admin/questions/${plain.body.id}`).expect(200)).body.tone).toBe('MILD');
    await adm().patch(`/v1/admin/questions/${plain.body.id}`, { tone: 'HOT' }).expect(400);
    const audit = await prisma.auditLog.findFirst({ where: { action: 'question.update', entityId: plain.body.id }, orderBy: { createdAt: 'asc' } });
    expect(audit?.diff).toMatchObject({ before: { tone: 'NORMAL' }, after: { tone: 'MILD' } });

    const byId = (a: string, b: string) => a.localeCompare(b);
    const ids = (res: { body: { items: { id: string }[] } }) => res.body.items.map((i) => i.id).sort(byId);
    const inPack = await adm().get(`/v1/admin/packs/${packId}/questions?tone=MILD`).expect(200);
    expect(inPack.body.total).toBe(2);
    expect(ids(inPack)).toEqual([plain.body.id, mild.body.id].sort(byId));
    const search = await adm().get(`/v1/admin/questions?packId=${packId}&tone=SPICY`).expect(200);
    expect(search.body).toMatchObject({ total: 1, items: [{ id: spicy.body.id, tone: 'SPICY', pack: { id: packId } }] });
    // Across all packs: every hit has the tone asked for (this suite's daily-pool template is one of them).
    const all = await adm().get(`/v1/admin/questions?tone=SPICY&q=${encodeURIComponent(`Tone test ${tag}`)}`).expect(200);
    expect(all.body.items.map((i: { id: string }) => i.id)).toEqual([own.spicy]);
    await adm().get(`/v1/admin/packs/${packId}/questions?tone=HOT`).expect(400);
  });

  it('admin: import takes an optional tone, export includes it', async () => {
    const csv = [
      'type,text_en,text_bs,options,isAnonymous,minMembers,ageRating,weight,tone',
      'PICK_ONE,Who would roast the groom at a wedding?,,,,,,,spicy',
      'PICK_ONE,Who remembers every birthday?,,,,,,,MILD',
      'PICK_ONE,Who would forget their own keys?,,,,,,,',
    ].join('\n');
    const bad = `${csv}\nPICK_ONE,Who is lukewarm?,,,,,,,HOT`;
    const dry = await adm().post(`/v1/admin/packs/${packId}/questions/import`, { format: 'csv', content: bad, dryRun: true }).expect(200);
    expect(dry.body).toMatchObject({ total: 4, valid: 3 });
    expect(dry.body.errors).toEqual([expect.objectContaining({ row: 4, path: 'tone' })]);
    const ok = await adm().post(`/v1/admin/packs/${packId}/questions/import`, { format: 'csv', content: csv, dryRun: false }).expect(200);
    expect(ok.body).toMatchObject({ created: 3, errors: [] });

    // Old files without the column still import (→ NORMAL); JSON takes the field as in content/packs/*.json.
    const old = 'type,text_en,text_bs,options,isAnonymous,minMembers,ageRating,weight\nPICK_ONE,Who would win at chess?,,,,,,';
    await adm().post(`/v1/admin/packs/${packId}/questions/import`, { format: 'csv', content: old, dryRun: false }).expect(200);
    const json = JSON.stringify([
      { type: 'PICK_ONE', text: { en: 'Who would cry at a cartoon?' }, tone: 'MILD' },
      { type: 'PICK_ONE', text: { en: 'Who would get lost with a map?' } },
    ]);
    await adm().post(`/v1/admin/packs/${packId}/questions/import`, { format: 'json', content: json, dryRun: false }).expect(200);

    const list = await adm().get(`/v1/admin/packs/${packId}/questions?pageSize=200`).expect(200);
    const toneOf = (en: string) => list.body.items.find((i: { text: { en: string } }) => i.text.en === en)?.tone;
    expect(toneOf('Who would roast the groom at a wedding?')).toBe('SPICY');
    expect(toneOf('Who remembers every birthday?')).toBe('MILD');
    expect(toneOf('Who would forget their own keys?')).toBe('NORMAL');
    expect(toneOf('Who would win at chess?')).toBe('NORMAL');
    expect(toneOf('Who would cry at a cartoon?')).toBe('MILD');
    expect(toneOf('Who would get lost with a map?')).toBe('NORMAL');

    const exported = await adm().get(`/v1/admin/packs/${packId}/questions/export?format=csv`).expect(200);
    const lines: string[] = exported.body.content.trim().split('\r\n');
    expect(lines[0]).toBe('type,text_en,text_bs,options,isAnonymous,minMembers,ageRating,weight,tone');
    expect(lines.find((l) => l.includes('roast the groom'))).toMatch(/,SPICY$/);
    expect(lines.find((l) => l.includes('every birthday'))).toMatch(/,MILD$/);
    const asJson = await adm().get(`/v1/admin/packs/${packId}/questions/export?format=json`).expect(200);
    const tones = new Map<string, string>(JSON.parse(asJson.body.content).map((x: { text: { en: string }; tone: string }) => [x.text.en, x.tone]));
    expect(tones.get('Who would roast the groom at a wedding?')).toBe('SPICY');
    // …and the export round-trips through import as duplicates.
    const again = await adm()
      .post(`/v1/admin/packs/${packId}/questions/import`, { format: 'csv', content: exported.body.content, dryRun: true })
      .expect(200);
    expect(again.body).toMatchObject({ total: 9, valid: 9, duplicates: 9, errors: [] });
  });
});
