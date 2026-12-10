import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { APP_CONFIG_DEFAULTS, AppConfigResponse } from './app-config.schemas.js';

type Section = keyof AppConfigResponse;

@Injectable()
export class AppConfigService {
  constructor(private readonly prisma: PrismaService) {}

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
    return parsed.success ? parsed.data : APP_CONFIG_DEFAULTS;
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
