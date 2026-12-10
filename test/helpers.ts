import { Test } from '@nestjs/testing';
import { INestApplication, StandardSchemaValidationPipe } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { GLOBAL_PREFIX } from '../src/openapi.js';
import { RedisIoAdapter } from '../src/realtime/redis-io.adapter.js';

// Requires the docker-compose services (Postgres + Redis) and DATABASE_URL / REDIS_URL in .env.
export async function createTestApp(): Promise<INestApplication<App>> {
  const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleFixture.createNestApplication<INestApplication<App>>();
  app.setGlobalPrefix(GLOBAL_PREFIX);
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  const io = new RedisIoAdapter(app);
  await io.connectToRedis();
  app.useWebSocketAdapter(io);
  await app.init();
  return app;
}

export interface TestUser {
  userId: string;
  accessToken: string;
  refreshToken: string;
  installId: string;
}

export async function signUp(app: INestApplication<App>, locale = 'bs'): Promise<TestUser> {
  const installId = randomUUID();
  const res = await request(app.getHttpServer())
    .post('/v1/auth/anonymous')
    .send({ installId, platform: 'IOS', locale, timezone: 'Europe/Sarajevo', appVersion: '1.0.0' })
    .expect(200);
  return { userId: res.body.user.id, accessToken: res.body.accessToken, refreshToken: res.body.refreshToken, installId };
}

export const api = (app: INestApplication<App>, user?: TestUser) => {
  const server = request(app.getHttpServer());
  const auth = (r: request.Test) => (user ? r.set('Authorization', `Bearer ${user.accessToken}`) : r);
  return {
    get: (url: string) => auth(server.get(url)),
    post: (url: string, body?: object) => auth(server.post(url)).send(body ?? {}),
    patch: (url: string, body?: object) => auth(server.patch(url)).send(body ?? {}),
    delete: (url: string) => auth(server.delete(url)),
  };
};
