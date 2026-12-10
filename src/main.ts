import 'dotenv/config';
import { StandardSchemaValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule } from '@nestjs/swagger';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { env } from './config/env.js';
import { buildOpenApiDocument, GLOBAL_PREFIX } from './openapi.js';
import { RedisIoAdapter } from './realtime/redis-io.adapter.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
  // Admin question import sends CSV/JSON in the body (a pack of a few hundred bilingual questions).
  app.useBodyParser('json', { limit: '2mb' });
  // Real client IP behind a load balancer (per-IP rate limits on the public website endpoints).
  if (env().TRUST_PROXY > 0) app.set('trust proxy', env().TRUST_PROXY);
  app.useLogger(app.get(Logger));
  app.setGlobalPrefix(GLOBAL_PREFIX);
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  app.enableCors({ origin: env().CORS_ORIGINS, credentials: true });
  app.enableShutdownHooks();

  // Socket.IO over Redis: the worker and every API instance can emit to the same rooms.
  const ioAdapter = new RedisIoAdapter(app);
  await ioAdapter.connectToRedis();
  app.useWebSocketAdapter(ioAdapter);

  SwaggerModule.setup('docs', app, buildOpenApiDocument(app), {
    jsonDocumentUrl: 'docs-json',
  });

  await app.listen(env().PORT);
}
await bootstrap();
