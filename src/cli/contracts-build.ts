/**
 * Writes contracts/openapi.json from the Nest app (preview mode: no DB / Redis needed)
 * and copies src/realtime/socket-events.ts → contracts/socket-events.ts (the Socket.IO contract).
 * Run: pnpm contracts:build. Commit the result together with the API change (PLAN.md §13.2).
 */
import './contracts-env.js';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { buildOpenApiDocument, GLOBAL_PREFIX } from '../openapi.js';

const app = await NestFactory.create(AppModule, { preview: true, logger: false });
app.setGlobalPrefix(GLOBAL_PREFIX);
const doc = buildOpenApiDocument(app);

// dist/cli → repo root
const outDir = join(import.meta.dirname, '..', '..', 'contracts');
mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, 'openapi.json');
writeFileSync(outFile, JSON.stringify(doc, null, 2) + '\n');
await app.close();

// dist/cli → repo root/src (the .ts source, not the compiled file)
copyFileSync(join(import.meta.dirname, '..', '..', 'src', 'realtime', 'socket-events.ts'), join(outDir, 'socket-events.ts'));

console.log(`OpenAPI written to ${outFile} (${Object.keys(doc.paths).length} paths)`);
