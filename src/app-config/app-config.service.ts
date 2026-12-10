import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AiClient } from '../ai/ai-client.js';
import { APP_CONFIG_DEFAULTS, AppConfigResponse } from './app-config.schemas.js';

type Section = keyof AppConfigResponse;

@Injectable()
export class AppConfigService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiClient,
  ) {}

  /** Defaults overridden section-by-section by AppConfig rows (key = top-level section name). */
  async getPublicConfig(): Promise<AppConfigResponse> {
    const rows = await this.prisma.appConfig.findMany();
    const merged: Record<string, unknown> = structuredClone(APP_CONFIG_DEFAULTS);
    for (const row of rows) {
      if (!(row.key in APP_CONFIG_DEFAULTS)) continue;
      const base = merged[row.key as Section];
      const value = row.value;
      merged[row.key] =
        isPlainObject(base) && isPlainObject(value) ? { ...base, ...value } : value;
    }
    // Validate so a bad dashboard edit can't break clients; fall back to defaults if invalid.
    const parsed = AppConfigResponse.safeParse(merged);
    const config = parsed.success ? parsed.data : structuredClone(APP_CONFIG_DEFAULTS);
    // AI questions (PLAN §3.15) need a provider key: without one the feature is off whatever the flag says.
    if (!this.ai.available) config.features = { ...config.features, aiQuestions: false };
    return config;
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
