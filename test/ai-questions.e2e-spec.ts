import { Test } from '@nestjs/testing';
import { INestApplication, StandardSchemaValidationPipe } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module.js';
import { GLOBAL_PREFIX } from '../src/openapi.js';
import { RedisIoAdapter } from '../src/realtime/redis-io.adapter.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { AiCallError, AiClient, type AiCompletion, type AiPrompt } from '../src/ai/ai-client.js';
import { api, signUp, type TestUser } from './helpers.js';

const TZ = 'Europe/Sarajevo';

const GOOD = [
  { type: 'PICK_ONE', text: 'Ko bi od nas prvi zaspao na proslavi?', options: [] },
  { type: 'YES_NO', text: 'Bismo li izdržali vikend bez telefona?', options: [] },
  { type: 'OPTIONS', text: 'Gdje bi naša ekipa otišla na ljeto?', options: ['More', 'Planina', 'Ostajemo kući'] },
  { type: 'WOULD_YOU_RATHER', text: 'Šta bismo radije svi zajedno?', options: ['Kampovanje', 'Hotel'] },
  { type: 'YES_NO', text: 'Planiramo li previše, a radimo premalo?', options: [] },
];

/** Stands in for the Anthropic client — these tests never call the real API. */
class FakeAiClient extends AiClient {
  on = true;
  calls: AiPrompt[] = [];
  next: (() => AiCompletion) | null = null;
  get available(): boolean {
    return this.on;
  }
  async generateQuestions(prompt: AiPrompt): Promise<AiCompletion> {
    this.calls.push(prompt);
    const make = this.next ?? (() => this.completion(GOOD));
    this.next = null;
    return make();
  }
  completion(questions: unknown[]): AiCompletion {
    return { output: { questions }, model: 'fake-model', inputTokens: 100, outputTokens: 50 };
  }
}

/** "Pitanja o vašoj ekipi (AI)" — PLAN §3.15. */
describe('AI questions (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const fake = new FakeAiClient();
  let admin: TestUser;
  let sara: TestUser;
  let mirza: TestUser;
  let groupId: string;
  let price: number;
  const base = () => `/v1/groups/${groupId}/ai-questions`;
  const balance = async (u: TestUser) => (await api(app, u).get('/v1/me/coins').expect(200)).body.balance as number;
  const setCoins = (u: TestUser, coinBalance: number) => prisma.user.update({ where: { id: u.userId }, data: { coinBalance } });
  const generations = (status: string) => prisma.aiGeneration.count({ where: { groupId, status } });

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AiClient)
      .useValue(fake)
      .compile();
    app = moduleFixture.createNestApplication<INestApplication<App>>();
    app.setGlobalPrefix(GLOBAL_PREFIX);
    app.useGlobalPipes(new StandardSchemaValidationPipe());
    const io = new RedisIoAdapter(app);
    await io.connectToRedis();
    app.useWebSocketAdapter(io);
    await app.init();
    prisma = app.get(PrismaService);

    [admin, sara, mirza] = await Promise.all([signUp(app), signUp(app), signUp(app)]);
    const g = await api(app, admin)
      .post('/v1/groups', { name: 'AI ekipa', nickname: 'Admir', dailyTime: '09:00', timezone: TZ })
      .expect(201);
    groupId = g.body.id;
    await api(app, sara).post('/v1/groups/join', { inviteCode: g.body.inviteCode, nickname: 'Sara' }).expect(200);
    await api(app, mirza).post('/v1/groups/join', { inviteCode: g.body.inviteCode, nickname: 'Mirza' }).expect(200);
    price = (await api(app).get('/v1/config').expect(200)).body.prices.aiQuestions;
    await setCoins(admin, price * 3);
  });

  afterAll(async () => {
    if (groupId) await prisma.group.delete({ where: { id: groupId } });
    await prisma.user.deleteMany({ where: { id: { in: [admin, sara, mirza].filter(Boolean).map((u) => u.userId) } } });
    await app.close();
  });

  it('without a provider key the feature is off: config flag false, endpoints refuse', async () => {
    fake.on = false;
    const cfg = await api(app).get('/v1/config').expect(200);
    expect(cfg.body.features.aiQuestions).toBe(false);
    const status = await api(app, admin).get(base()).expect(200);
    expect(status.body.enabled).toBe(false);
    const res = await api(app, admin).post(`${base()}/preview`).expect(400);
    expect(res.body.code).toBe('FEATURE_DISABLED');
    expect(fake.calls).toHaveLength(0);

    fake.on = true;
    const on = await api(app).get('/v1/config').expect(200);
    expect(on.body.features.aiQuestions).toBe(true);
  });

  it('only the group admin can generate or confirm; outsiders see nothing', async () => {
    const preview = await api(app, sara).post(`${base()}/preview`).expect(403);
    expect(preview.body.code).toBe('ADMIN_ONLY');
    const confirm = await api(app, sara)
      .post(`${base()}/confirm`, { draftId: randomUUID(), keys: ['q1'], idempotencyKey: randomUUID() })
      .expect(403);
    expect(confirm.body.code).toBe('ADMIN_ONLY');
    await api(app, sara).get(base()).expect(200);
    const stranger = await signUp(app);
    await api(app, stranger).get(base()).expect(404);
    await prisma.user.delete({ where: { id: stranger.userId } });
    expect(fake.calls).toHaveLength(0);
  });

  it('needs the coins before the provider is called', async () => {
    await setCoins(admin, price - 1);
    const res = await api(app, admin).post(`${base()}/preview`).expect(409);
    expect(res.body.code).toBe('INSUFFICIENT_COINS');
    expect(fake.calls).toHaveLength(0);
    await setCoins(admin, price * 3);
  });

  it('a rejected or failed generation costs nothing and does not use up the weekly limit', async () => {
    const before = await balance(admin);
    // Only 2 of these pass the checks (placeholder, a named member in a PICK_ONE, too few options, unknown type).
    fake.next = () =>
      fake.completion([
        GOOD[0],
        GOOD[1],
        { type: 'PICK_ONE', text: 'Who is most like {X}?', options: [] },
        { type: 'PICK_ONE', text: 'Ko se najviše druži sa Sara?', options: [] },
        { type: 'OPTIONS', text: 'Samo jedna opcija?', options: ['Jedna'] },
        { type: 'PREDICT', text: 'Nedozvoljen tip?', options: ['a', 'b'] },
      ]);
    const rejected = await api(app, admin).post(`${base()}/preview`).expect(422);
    expect(rejected.body.code).toBe('AI_GENERATION_REJECTED');
    expect(rejected.body.questions).toBeUndefined();

    fake.next = () => {
      throw new AiCallError('provider down');
    };
    const failed = await api(app, admin).post(`${base()}/preview`).expect(503);
    expect(failed.body.code).toBe('AI_GENERATION_FAILED');

    expect(await balance(admin)).toBe(before);
    expect(await generations('REJECTED')).toBe(1);
    expect(await generations('FAILED')).toBe(1);
    const status = await api(app, admin).get(base()).expect(200);
    expect(status.body).toMatchObject({ enabled: true, price, free: false, queued: 0 });
    expect(status.body.generationsLeft).toBe(2);
    expect(await prisma.groupQuestion.count({ where: { groupId, source: 'AI' } })).toBe(0);
  });

  it('preview → confirm: charged once (retry is idempotent), kept questions are queued as AI questions', async () => {
    const before = await balance(admin);
    const preview = await api(app, admin).post(`${base()}/preview`).expect(200);
    expect(preview.body).toMatchObject({ price, free: false });
    expect(preview.body.questions.map((q: { key: string }) => q.key)).toEqual(['q1', 'q2', 'q3', 'q4', 'q5']);
    expect(preview.body.questions[2]).toMatchObject({ type: 'OPTIONS', options: ['More', 'Planina', 'Ostajemo kući'] });
    expect(await balance(admin)).toBe(before); // nothing charged for looking
    expect(await prisma.groupQuestion.count({ where: { groupId, source: 'AI' } })).toBe(0);

    // Privacy: the prompt holds nicknames and the group name — never ids.
    const prompt = fake.calls.at(-1)!;
    const sent = `${prompt.system}\n${prompt.user}`;
    for (const name of ['AI ekipa', 'Admir', 'Sara', 'Mirza']) expect(sent).toContain(name);
    for (const id of [admin.userId, sara.userId, mirza.userId, groupId]) expect(sent).not.toContain(id);

    const draftId = preview.body.draftId as string;
    await api(app, admin).post(`${base()}/confirm`, { draftId, keys: [], idempotencyKey: randomUUID() }).expect(400);
    const unknown = await api(app, admin)
      .post(`${base()}/confirm`, { draftId, keys: ['q1', 'q9'], idempotencyKey: randomUUID() })
      .expect(400);
    expect(unknown.body.code).toBe('INVALID_CHOICE');

    const idempotencyKey = randomUUID();
    const body = { draftId, keys: ['q1', 'q3'], idempotencyKey };
    const confirmed = await api(app, admin).post(`${base()}/confirm`, body).expect(200);
    expect(confirmed.body.questionIds).toHaveLength(2);
    expect(confirmed.body).toMatchObject({ paidCoins: price, balance: before - price });

    const retry = await api(app, admin).post(`${base()}/confirm`, body).expect(200);
    expect(retry.body).toEqual(confirmed.body);
    expect(await balance(admin)).toBe(before - price);
    expect(await prisma.coinTransaction.count({ where: { userId: admin.userId, reason: 'AI_QUESTIONS' } })).toBe(1);
    expect(await prisma.groupQuestion.count({ where: { groupId, source: 'AI' } })).toBe(2);

    // The draft is used up: another confirm with a new key cannot queue it again.
    const again = await api(app, admin)
      .post(`${base()}/confirm`, { draftId, keys: ['q2'], idempotencyKey: randomUUID() })
      .expect(409);
    expect(again.body.code).toBe('AI_DRAFT_EXPIRED');
    expect(await balance(admin)).toBe(before - price);

    // Served like own questions: CUSTOM slots, marked as AI, no author.
    const today = await api(app, sara).get(`/v1/groups/${groupId}/today`).expect(200);
    const slots = today.body.slots.filter((s: { kind: string }) => s.kind === 'CUSTOM');
    expect(slots).toHaveLength(2);
    expect(slots.every((s: { question: { ai: boolean; author: unknown } }) => s.question.ai === true && s.question.author === null)).toBe(true);

    const qid = confirmed.body.questionIds[0] as string;
    await api(app, sara).post(`/v1/groups/${groupId}/questions/${qid}/reveal`).expect(200);
    const q = await api(app, sara).get(`/v1/groups/${groupId}/questions/${qid}`).expect(200);
    expect(q.body).toMatchObject({ kind: 'CUSTOM', ai: true, type: 'PICK_ONE', text: GOOD[0]!.text });
    expect(q.body.options).toHaveLength(3);
    await api(app, sara).post(`/v1/groups/${groupId}/questions/${qid}/answer`, { choice: [q.body.options[0].key] }).expect(200);

    const status = await api(app, admin).get(base()).expect(200);
    expect(status.body).toMatchObject({ queued: 2, generationsLeft: 1 });
    expect(await prisma.aiGeneration.findFirst({ where: { id: draftId } })).toMatchObject({
      status: 'OK',
      questionCount: 5,
      model: 'fake-model',
      inputTokens: 100,
      outputTokens: 50,
    });
  });

  it('premium group: the first batch in a week is free; weekly limit stops further generations', async () => {
    await prisma.group.update({ where: { id: groupId }, data: { isPremium: true } });
    await setCoins(admin, 0);
    const before = await balance(admin);
    const preview = await api(app, admin).post(`${base()}/preview`).expect(200);
    expect(preview.body.free).toBe(true);
    const confirmed = await api(app, admin)
      .post(`${base()}/confirm`, { draftId: preview.body.draftId, keys: ['q5'], idempotencyKey: randomUUID() })
      .expect(200);
    expect(confirmed.body).toMatchObject({ paidCoins: 0, balance: before });
    const status = await api(app, admin).get(base()).expect(200);
    expect(status.body).toMatchObject({ free: false, generationsLeft: 0, queued: 3 });

    await setCoins(admin, price * 3);
    const calls = fake.calls.length;
    const limited = await api(app, admin).post(`${base()}/preview`).expect(409);
    expect(limited.body.code).toBe('AI_LIMIT_REACHED');
    expect(fake.calls).toHaveLength(calls);
  });
});
