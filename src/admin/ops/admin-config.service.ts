import { BadRequestException, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AppConfigService } from '../../app-config/app-config.service.js';
import { APP_CONFIG_DEFAULTS, AppConfigResponse } from '../../app-config/app-config.schemas.js';
import { AuditService } from '../core/audit.service.js';
import { CONFIG_SECTIONS, type AdminConfigSection, type AdminConfigState } from './admin-ops.schemas.js';

/**
 * AppConfig editor (PLAN §10.8): one AppConfig row per top-level section of GET /v1/config. AppConfigService reads
 * the rows on every request, so a change applies immediately.
 */
@Injectable()
export class AdminConfigService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly audit: AuditService,
  ) {}

  async state(): Promise<AdminConfigState> {
    const [rows, effective] = await Promise.all([
      this.prisma.appConfig.findMany({ orderBy: { key: 'asc' } }),
      this.config.getPublicConfig(),
    ]);
    return {
      defaults: APP_CONFIG_DEFAULTS,
      overrides: rows
        .filter((r) => (CONFIG_SECTIONS as string[]).includes(r.key))
        .map((r) => ({ section: r.key, value: r.value, updatedAt: r.updatedAt.toISOString() })),
      effective,
      sections: CONFIG_SECTIONS,
    };
  }

  /**
   * Validates `value` against the section's schema (object sections: a partial, strict — unknown keys rejected;
   * arrays/records: the full value) and that the merged config is still valid. 400 INVALID_CHOICE with `issues`.
   */
  async update(adminId: string, section: AdminConfigSection, value: unknown): Promise<AdminConfigState> {
    const schema = AppConfigResponse.shape[section] as z.ZodType;
    const sectionSchema = schema instanceof z.ZodObject ? schema.partial().strict() : schema;
    const parsed = sectionSchema.safeParse(value);
    if (!parsed.success) throw invalid(section, parsed.error.issues);

    const base = APP_CONFIG_DEFAULTS[section];
    const merged = { ...APP_CONFIG_DEFAULTS, [section]: isPlainObject(base) && isPlainObject(parsed.data) ? { ...base, ...parsed.data } : parsed.data };
    const full = AppConfigResponse.safeParse(merged);
    if (!full.success) throw invalid(section, full.error.issues);

    const before = await this.prisma.appConfig.findUnique({ where: { key: section } });
    const stored = parsed.data as Prisma.InputJsonValue;
    await this.prisma.$transaction(async (tx) => {
      await tx.appConfig.upsert({ where: { key: section }, create: { key: section, value: stored }, update: { value: stored } });
      await this.audit.log(adminId, 'config.update', 'appConfig', section, { before: before?.value ?? null, after: stored }, tx);
    });
    return this.state();
  }

  /** Back to the built-in defaults for this section. */
  async reset(adminId: string, section: AdminConfigSection): Promise<AdminConfigState> {
    const before = await this.prisma.appConfig.findUnique({ where: { key: section } });
    if (before) {
      await this.prisma.$transaction(async (tx) => {
        await tx.appConfig.delete({ where: { key: section } });
        await this.audit.log(adminId, 'config.reset', 'appConfig', section, { before: before.value }, tx);
      });
    }
    return this.state();
  }
}

function invalid(section: string, issues: z.core.$ZodIssue[]): BadRequestException {
  const list = issues.map((i) => ({ path: [section, ...i.path.map(String)].join('.'), message: i.message }));
  return new BadRequestException({
    statusCode: 400,
    code: 'INVALID_CHOICE',
    message: list.map((i) => `${i.path}: ${i.message}`).join('; '),
    issues: list,
  });
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
