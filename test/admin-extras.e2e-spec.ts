import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import sharp from 'sharp';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { hashPassword } from '../src/admin/core/password.js';
import { api, createTestApp, signUp, type TestUser } from './helpers.js';

/** Dashboard follow-ups: pack icon upload, editing unsent broadcasts, question search across packs. */
describe('Admin extras (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const tag = randomUUID().slice(0, 8);
  const admin = { email: `extras-admin-${tag}@test.local`, password: 'extras-admin-pw-1' };
  let token: string;
  let packId: string;
  const broadcastIds: string[] = [];
  const users: TestUser[] = [];
  let groupId: string | undefined;

  const auth = () => ({ Authorization: `Bearer ${token}` });
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await prisma.adminUser.create({ data: { email: admin.email, role: 'ADMIN', passwordHash: await hashPassword(admin.password) } });
    token = (await http().post('/v1/admin/auth/login').send(admin).expect(200)).body.accessToken;
    const section = await prisma.packSection.findFirstOrThrow({ orderBy: { order: 'asc' } });
    const pack = await prisma.pack.create({
      data: { sectionId: section.id, slug: `extras-${tag}`, name: { en: `Extras ${tag}`, bs: `Ekstra ${tag}` }, emoji: '🧪', isActive: true, priceCoins: 100 },
    });
    packId = pack.id;
    await prisma.questionTemplate.create({
      data: { packId, type: 'PICK_ONE', text: { en: `Who would juggle flaming pineapples ${tag}?`, bs: `Ko bi žonglirao zapaljenim ananasima ${tag}?` } },
    });
  });

  afterAll(async () => {
    await prisma.broadcast.deleteMany({ where: { id: { in: broadcastIds } } });
    if (groupId) await prisma.group.delete({ where: { id: groupId } });
    await prisma.user.deleteMany({ where: { id: { in: users.map((u) => u.userId) } } });
    await prisma.pack.delete({ where: { id: packId } });
    const a = await prisma.adminUser.findUniqueOrThrow({ where: { email: admin.email } });
    await prisma.auditLog.deleteMany({ where: { adminId: a.id } });
    await prisma.adminUser.delete({ where: { id: a.id } });
    await app.close();
  });

  it('searches questions across all packs, in any language, and names the pack', async () => {
    const byBs = await http().get(`/v1/admin/questions?q=${encodeURIComponent(`ananasima ${tag}`)}`).set(auth()).expect(200);
    expect(byBs.body.total).toBe(1);
    expect(byBs.body.items[0]).toMatchObject({ packId, pack: { id: packId, slug: `extras-${tag}`, emoji: '🧪' } });

    const filtered = await http().get(`/v1/admin/questions?q=${tag}&type=YES_NO`).set(auth()).expect(200);
    expect(filtered.body.total).toBe(0);
    const inPack = await http().get(`/v1/admin/questions?packId=${packId}`).set(auth()).expect(200);
    expect(inPack.body.total).toBe(1);
  });

  it('uploads a pack icon (→ 512px webp), the app sees it, and it can be removed', async () => {
    const png = await sharp({ create: { width: 300, height: 200, channels: 4, background: { r: 200, g: 255, b: 61, alpha: 1 } } })
      .png()
      .toBuffer();
    const up = await http().post(`/v1/admin/packs/${packId}/icon`).set(auth()).attach('file', png, 'icon.png').expect(200);
    const iconUrl: string = up.body.iconUrl;
    expect(iconUrl).toMatch(/\/packs\/.+\.webp$/);

    users.push(...(await Promise.all([signUp(app), signUp(app), signUp(app)])));
    const g = await api(app, users[0])
      .post('/v1/groups', { name: 'Ikone', nickname: 'A', dailyTime: '21:00', timezone: 'Europe/Sarajevo' })
      .expect(201);
    groupId = g.body.id;
    const catalog = await api(app, users[0]).get(`/v1/groups/${groupId}/packs`).expect(200);
    const cards = JSON.stringify(catalog.body);
    expect(cards).toContain(iconUrl);

    await http().post(`/v1/admin/packs/${packId}/icon`).set(auth()).attach('file', Buffer.from('not an image'), 'x.png').expect(400);
    const removed = await http().delete(`/v1/admin/packs/${packId}/icon`).set(auth()).expect(200);
    expect(removed.body.iconUrl).toBeNull();
  });

  it('edits an unsent broadcast; a sent one is locked', async () => {
    const created = await http().post('/v1/admin/broadcasts').set(auth()).send({ title: 'Draft', body: 'Hello' }).expect(201);
    broadcastIds.push(created.body.id);
    const id = created.body.id as string;

    const later = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const scheduled = await http()
      .patch(`/v1/admin/broadcasts/${id}`)
      .set(auth())
      .send({ title: 'Big news', audience: { locale: 'bs' }, scheduledAt: later })
      .expect(200);
    expect(scheduled.body).toMatchObject({ title: 'Big news', body: 'Hello', status: 'SCHEDULED', audience: { locale: 'bs' } });

    const draft = await http().patch(`/v1/admin/broadcasts/${id}`).set(auth()).send({ scheduledAt: null }).expect(200);
    expect(draft.body.status).toBe('DRAFT');
    expect((await http().get(`/v1/admin/broadcasts/${id}`).set(auth()).expect(200)).body).toMatchObject({ title: 'Big news', status: 'DRAFT' });
    await http()
      .patch(`/v1/admin/broadcasts/${id}`)
      .set(auth())
      .send({ scheduledAt: new Date(Date.now() - 86_400_000).toISOString() })
      .expect(400);

    await http().post(`/v1/admin/broadcasts/${id}/send-now`).set(auth()).expect(200);
    const locked = await http().patch(`/v1/admin/broadcasts/${id}`).set(auth()).send({ title: 'Too late' }).expect(409);
    expect(locked.body.code).toBe('INVALID_STATE');
  });
});
