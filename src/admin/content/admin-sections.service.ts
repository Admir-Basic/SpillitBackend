import { Injectable } from '@nestjs/common';
import { Prisma, type PackSection } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../core/audit.service.js';
import { conflict, notFound } from '../../common/errors.js';
import { cleanI18n, type AdminI18nText } from './question-rules.js';
import type {
  AdminPackSection,
  AdminPackSectionList,
  CreatePackSectionRequest,
  UpdatePackSectionRequest,
} from './admin-content.schemas.js';

/** Packs-tab sections (PLAN §10.4): CRUD + drag & drop order. */
@Injectable()
export class AdminSectionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<AdminPackSectionList> {
    const rows = await this.prisma.packSection.findMany({
      orderBy: [{ order: 'asc' }, { key: 'asc' }],
      include: { _count: { select: { packs: true } } },
    });
    return { items: rows.map((s) => this.dto(s, s._count.packs)) };
  }

  async create(adminId: string, input: CreatePackSectionRequest): Promise<AdminPackSection> {
    const last = await this.prisma.packSection.aggregate({ _max: { order: true } });
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const s = await tx.packSection.create({
          data: {
            key: input.key,
            name: cleanI18n(input.name),
            emoji: input.emoji ?? null,
            isActive: input.isActive,
            order: (last._max.order ?? 0) + 1,
          },
        });
        await this.audit.log(adminId, 'packSection.create', 'packSection', s.id, { key: s.key }, tx);
        return s;
      });
      return this.dto(row, 0);
    } catch (err) {
      throw uniqueViolation(err, `Section "${input.key}" already exists`);
    }
  }

  async update(adminId: string, id: string, input: UpdatePackSectionRequest): Promise<AdminPackSection> {
    const before = await this.require(id);
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const s = await tx.packSection.update({
          where: { id },
          data: {
            key: input.key,
            name: input.name ? cleanI18n(input.name) : undefined,
            emoji: input.emoji,
            isActive: input.isActive,
          },
          include: { _count: { select: { packs: true } } },
        });
        await this.audit.log(adminId, 'packSection.update', 'packSection', id, { before: pick(before, input), after: input }, tx);
        return s;
      });
      return this.dto(row, row._count.packs);
    } catch (err) {
      throw uniqueViolation(err, `Section "${input.key}" already exists`);
    }
  }

  /** Only empty sections can be deleted (move or delete their packs first). */
  async remove(adminId: string, id: string): Promise<void> {
    const section = await this.require(id);
    const packs = await this.prisma.pack.count({ where: { sectionId: id } });
    if (packs > 0) throw conflict('INVALID_STATE', `Section still has ${packs} pack(s)`);
    await this.prisma.$transaction(async (tx) => {
      await tx.packSection.delete({ where: { id } });
      await this.audit.log(adminId, 'packSection.delete', 'packSection', id, { key: section.key }, tx);
    });
  }

  /** `ids` in the new order; sections not listed keep their order after the listed ones. */
  async reorder(adminId: string, ids: string[]): Promise<AdminPackSectionList> {
    await this.prisma.$transaction(async (tx) => {
      const all = await tx.packSection.findMany({ orderBy: [{ order: 'asc' }, { key: 'asc' }], select: { id: true } });
      const known = new Set(all.map((s) => s.id));
      const missing = ids.filter((id) => !known.has(id));
      if (missing.length) throw notFound(`Unknown section(s): ${missing.join(', ')}`);
      const order = [...new Set(ids), ...all.map((s) => s.id).filter((id) => !ids.includes(id))];
      for (const [i, id] of order.entries()) await tx.packSection.update({ where: { id }, data: { order: i + 1 } });
      await this.audit.log(adminId, 'packSection.reorder', 'packSection', null, { ids: order }, tx);
    });
    return this.list();
  }

  private async require(id: string): Promise<PackSection> {
    const s = await this.prisma.packSection.findUnique({ where: { id } });
    if (!s) throw notFound('Section not found');
    return s;
  }

  private dto(s: PackSection, packsCount: number): AdminPackSection {
    return {
      id: s.id,
      key: s.key,
      name: s.name as AdminI18nText,
      emoji: s.emoji,
      order: s.order,
      isActive: s.isActive,
      packsCount,
    };
  }
}

/** P2002 (unique) → 409 ALREADY_EXISTS; anything else is rethrown. */
export function uniqueViolation(err: unknown, message: string): Error {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return conflict('ALREADY_EXISTS', message);
  return err instanceof Error ? err : new Error(String(err));
}

/** The fields of `row` that `patch` changes (for audit before/after). */
export function pick(row: object, patch: object): Record<string, unknown> {
  const src = row as Record<string, unknown>;
  return Object.fromEntries(Object.keys(patch).map((k) => [k, src[k]]));
}
