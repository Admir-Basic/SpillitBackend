import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, StandardSchemaValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';
import { GLOBAL_PREFIX } from './../src/openapi.js';

// Requires the docker-compose Postgres (DATABASE_URL in .env).
describe('App (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix(GLOBAL_PREFIX);
    app.useGlobalPipes(new StandardSchemaValidationPipe());
    await app.init();
  });

  it('GET /v1/health', async () => {
    const res = await request(app.getHttpServer()).get('/v1/health').expect(200);
    expect(res.body).toMatchObject({ status: 'ok', db: 'up' });
  });

  it('GET /v1/config returns prices and limits', async () => {
    const res = await request(app.getHttpServer()).get('/v1/config').expect(200);
    expect(res.body.prices.customQuestion).toBe(300);
    expect(res.body.limits.minActiveMembers).toBe(3);
  });

  afterAll(async () => {
    await app.close();
  });
});
