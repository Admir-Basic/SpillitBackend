import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';

/**
 * Single place that builds the OpenAPI document. Used by main.ts (/docs, /docs-json)
 * and by scripts/contracts-build.ts (contracts/openapi.json — the contract for mobile & dashboard).
 */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Spillit API')
    .setDescription('Spillit backend API. Source of truth for spillit-mobile and spillit-dashboard (orval).')
    .setVersion('1')
    .addBearerAuth()
    // Admin dashboard token (separate secret/audience) — /v1/admin/* only.
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'admin')
    .build();

  return SwaggerModule.createDocument(app, config, {
    operationIdFactory: (controllerKey, methodKey) =>
      `${controllerKey.replace(/Controller$/, '').replace(/^./, (c) => c.toLowerCase())}_${methodKey}`,
  });
}

export const GLOBAL_PREFIX = 'v1';
