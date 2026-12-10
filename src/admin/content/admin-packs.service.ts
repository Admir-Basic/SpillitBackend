import { Injectable } from '@nestjs/common';
import { Prisma, type Pack, type PackSection } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { StorageService } from '../../storage/storage.service.js';
import { AuditService } from '../core/audit.service.js';
import { FINANCE_ROLES, type AuthAdmin } from '../core/admin-auth.js';
import { conflict, notFound } from '../../common/errors.js';
import { pickText } from '../../common/i18n.js';
import { cleanI18n, type AdminI18nList, type AdminI18nText } from './question-rules.js';
import { pick, uniqueViolation } from './admin-sections.service.js';
import type {
  AdminPackDetail,
  AdminPackListItem,
  AdminPackPage,
  AdminPackStats,
  CreatePackRequest,
  DeletePackResult,
  PackListQuery,
  UpdatePackRequest,
} from './admin-content.schemas.js';

type PackWithSection = Pack & { section: PackSection | null };

/** Fields of the system `daily` pack that must not change (it is the free base pool, PLAN §5.1). */
const SYSTEM_LOCKED: (keyof UpdatePackRequest)[] = ['slug', 'priceCoins', 'iapProductId', 'isActive', 'mode'];

/** Packs (PLAN §6.1, §10.4): table with sales/rating stats, detail, create/update, order, deactivate. */
@Injectable()
export class AdminPacksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
  ) {}

  /** Upload (or replace) the pack's icon image; the old file is removed after the switch. */
  async setIcon(admin: AuthAdmin, id: string, file: Buffer): Promise<AdminPackDetail> {
    const before = await this.prisma.pack.findUnique({ where: { id }, select: { iconUrl: true } });
    if (!before) throw notFound('Pack not found');
    const iconUrl = await this.storage.uploadPackIcon(id, file);
    await this.prisma.pack.update({ where: { id }, data: { iconUrl } });
    await this.audit.log(admin.adminId, 'pack.icon', 'pack', id, { iconUrl });
    await this.storage.deleteByUrl(before.iconUrl);
    return this.detail(admin, id);
  }

  /** Back to the emoji. */
  async removeIcon(admin: AuthAdmin, id: string): Promise<AdminPackDetail> {
    const before = await this.prisma.pack.findUnique({ where: { id }, select: { iconUrl: true } });
    if (!before) throw notFound('Pack not found');
    if (before.iconUrl) {
      await this.prisma.pack.update({ where: { id }, data: { iconUrl: null } });
      await this.audit.log(admin.adminId, 'pack.icon.remove', 'pack', id, {});
      await this.storage.deleteByUrl(before.iconUrl);
    }
    return this.detail(admin, id);
  }

  async list(admin: AuthAdmin, query: PackListQuery): Promise<AdminPackPage> {
    const where: Prisma.PackWhereInput = {
      sectionId: query.sectionId,
      isActive: query.active === undefined ? undefined : query.active === 'true',
      mode: query.mode,
    };
    const packs = await this.prisma.pack.findMany({ where, include: { section: true } });
    const stats = await this.stats(packs.map((p) => p.id), admin);
    const q = query.q?.toLocaleLowerCase();
    let items = packs
      .filter((p) => !q || p.slug.includes(q) || Object.values(p.name as AdminI18nText).some((n) => n.toLocaleLowerCase().includes(q)))
      .map((p) => this.listItem(p, stats.get(p.id)!));

    const byName = (a: AdminPackListItem, b: AdminPackListItem) => pickText(a.name).localeCompare(pickText(b.name));
    const created = new Map(packs.map((p) => [p.id, p.createdAt.getTime()]));
    const sorters: Record<PackListQuery['sort'], (a: AdminPackListItem, b: AdminPackListItem) => number> = {
      order: (a, b) => a.order - b.order || (created.get(a.id)! - created.get(b.id)!),
      name: byName,
      unlocks: (a, b) => b.stats.unlocks.total - a.stats.unlocks.total || byName(a, b),
      createdAt: (a, b) => created.get(a.id)! - created.get(b.id)!,
      '-createdAt': (a, b) => created.get(b.id)! - created.get(a.id)!,
    };
    items = items.sort(sorters[query.sort]);
    const total = items.length;
    const start = (query.page - 1) * query.pageSize;
    return { items: items.slice(start, start + query.pageSize), total, page: query.page, pageSize: query.pageSize };
  }

  async detail(admin: AuthAdmin, id: string): Promise<AdminPackDetail> {
    const pack = await this.prisma.pack.findUnique({ where: { id }, include: { section: true } });
    if (!pack) throw notFound('Pack not found');
    const stats = await this.stats([id], admin);
    return this.detailDto(pack, stats.get(id)!);
  }

  async create(admin: AuthAdmin, input: CreatePackRequest): Promise<AdminPackDetail> {
    if (input.sectionId) await this.requireSection(input.sectionId);
    const last = await this.prisma.pack.aggregate({ _max: { order: true } });
    try {
      const pack = await this.prisma.$transaction(async (tx) => {
        const p = await tx.pack.create({
          data: {
            slug: input.slug,
            ...this.data(input),
            order: (last._max.order ?? 0) + 1,
          } as Prisma.PackUncheckedCreateInput,
        });
        await this.audit.log(admin.adminId, 'pack.create', 'pack', p.id, { slug: p.slug, priceCoins: p.priceCoins }, tx);
        return p;
      });
      return this.detail(admin, pack.id);
    } catch (err) {
      throw uniqueViolation(err, `Pack "${input.slug}" already exists`);
    }
  }

  async update(admin: AuthAdmin, id: string, input: UpdatePackRequest): Promise<AdminPackDetail> {
    const before = await this.prisma.pack.findUnique({ where: { id } });
    if (!before) throw notFound('Pack not found');
    if (before.isSystem) {
      const changed = SYSTEM_LOCKED.filter((k) => input[k] !== undefined && input[k] !== before[k]);
      if (changed.length) throw conflict('INVALID_STATE', `The system pack's ${changed.join(', ')} can't change`);
    }
    if (input.sectionId) await this.requireSection(input.sectionId);
    // WRITE questions (PLAN §3.14) are never played in a quick game.
    if (input.mode === 'QUICK' && before.mode !== 'QUICK' && (await this.prisma.questionTemplate.count({ where: { packId: id, type: 'WRITE' } })) > 0) {
      throw conflict('INVALID_STATE', 'A pack with WRITE questions cannot become a quick game (QUICK) pack');
    }
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.pack.update({ where: { id }, data: { slug: input.slug, ...this.data(input) } as Prisma.PackUncheckedUpdateInput });
        await this.audit.log(admin.adminId, 'pack.update', 'pack', id, { before: pick(before, input), after: input }, tx);
      });
    } catch (err) {
      throw uniqueViolation(err, `Pack "${input.slug}" already exists`);
    }
    return this.detail(admin, id);
  }

  /**
   * Hard delete only for a pack nobody ever used (no GroupPack, promo code or group question from its templates);
   * otherwise it is only deactivated (groups keep what they own). The system pack can't be removed.
   */
  async remove(admin: AuthAdmin, id: string): Promise<DeletePackResult> {
    const pack = await this.prisma.pack.findUnique({ where: { id } });
    if (!pack) throw notFound('Pack not found');
    if (pack.isSystem) throw conflict('INVALID_STATE', 'The system pack cannot be deleted');
    const [owned, promos, played, quickGames] = await Promise.all([
      this.prisma.groupPack.count({ where: { packId: id } }),
      this.prisma.promoCode.count({ where: { packId: id } }),
      this.prisma.groupQuestion.count({ where: { template: { packId: id } } }),
      this.prisma.quickGame.count({ where: { packId: id } }),
    ]);
    return this.prisma.$transaction(async (tx) => {
      if (owned + promos + played + quickGames > 0) {
        await tx.pack.update({ where: { id }, data: { isActive: false } });
        await this.audit.log(admin.adminId, 'pack.deactivate', 'pack', id, { slug: pack.slug, owned, promos, played }, tx);
        return { result: 'DEACTIVATED' as const };
      }
      await tx.pack.delete({ where: { id } });
      await this.audit.log(admin.adminId, 'pack.delete', 'pack', id, { slug: pack.slug }, tx);
      return { result: 'DELETED' as const };
    });
  }

  /** `ids` in the new order; packs not listed follow in their current order. */
  async reorder(admin: AuthAdmin, ids: string[]): Promise<AdminPackPage> {
    await this.prisma.$transaction(async (tx) => {
      const all = await tx.pack.findMany({ orderBy: [{ order: 'asc' }, { createdAt: 'asc' }], select: { id: true } });
      const known = new Set(all.map((p) => p.id));
      const missing = ids.filter((id) => !known.has(id));
      if (missing.length) throw notFound(`Unknown pack(s): ${missing.join(', ')}`);
      const order = [...new Set(ids), ...all.map((p) => p.id).filter((id) => !ids.includes(id))];
      for (const [i, id] of order.entries()) await tx.pack.update({ where: { id }, data: { order: i } });
      await this.audit.log(admin.adminId, 'pack.reorder', 'pack', null, { ids: order }, tx);
    });
    return this.list(admin, { page: 1, pageSize: 200, sort: 'order' });
  }

  /** Question counts, unlocks by payment, IAP revenue (finance roles only) and 👍 share per pack. */
  async stats(packIds: string[], admin: AuthAdmin): Promise<Map<string, AdminPackStats>> {
    const finance = FINANCE_ROLES.includes(admin.role);
    const [templates, unlocks, revenue] = await Promise.all([
      this.prisma.questionTemplate.groupBy({
        by: ['packId', 'isActive'],
        where: { packId: { in: packIds } },
        _count: { _all: true },
        _sum: { ratingUp: true, ratingDown: true },
      }),
      this.prisma.groupPack.groupBy({ by: ['packId', 'paidWith'], where: { packId: { in: packIds } }, _count: { _all: true } }),
      finance && packIds.length
        ? this.prisma.$queryRaw<{ packId: string; usd: unknown }[]>`
            SELECT gp."packId" AS "packId", SUM(p."priceUsd") AS usd
            FROM "GroupPack" gp JOIN "Purchase" p ON p.id = gp."purchaseId"
            WHERE p.status = 'COMPLETED'
            GROUP BY gp."packId"`
        : Promise.resolve([]),
    ]);
    const out = new Map<string, AdminPackStats>();
    for (const id of packIds) {
      out.set(id, {
        questions: { active: 0, total: 0 },
        unlocks: { total: 0, coins: 0, iap: 0, free: 0, promo: 0 },
        revenueUsd: finance ? 0 : null,
        rating: { up: 0, down: 0, share: null },
      });
    }
    for (const t of templates) {
      const s = out.get(t.packId)!;
      s.questions.total += t._count._all;
      if (t.isActive) s.questions.active += t._count._all;
      s.rating.up += t._sum.ratingUp ?? 0;
      s.rating.down += t._sum.ratingDown ?? 0;
    }
    for (const u of unlocks) {
      const s = out.get(u.packId)!;
      s.unlocks.total += u._count._all;
      const key = ({ COINS: 'coins', IAP: 'iap', FREE: 'free', PROMO: 'promo' } as const)[u.paidWith];
      s.unlocks[key] += u._count._all;
    }
    for (const r of revenue) {
      const s = out.get(r.packId);
      if (s) s.revenueUsd = Math.round(Number(r.usd ?? 0) * 100) / 100;
    }
    for (const s of out.values()) {
      const votes = s.rating.up + s.rating.down;
      s.rating.share = votes ? Math.round((s.rating.up / votes) * 1000) / 1000 : null;
    }
    return out;
  }

  private async requireSection(id: string): Promise<void> {
    if (!(await this.prisma.packSection.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Section not found');
  }

  /** Request → Prisma data (undefined = unchanged; null clears optional fields). */
  private data(input: UpdatePackRequest) {
    const i18n = <T extends Record<string, unknown>>(v: T | null | undefined) => (v ? cleanI18n(v) : v);
    return {
      sectionId: input.sectionId,
      name: i18n(input.name),
      subtitle: jsonOrNull(i18n(input.subtitle)),
      description: jsonOrNull(i18n(input.description)),
      examples: jsonOrNull(i18n(input.examples)),
      emoji: input.emoji,
      iconUrl: input.iconUrl,
      color: jsonOrNull(input.color),
      priceCoins: input.priceCoins,
      iapProductId: input.iapProductId,
      questionsPerPurchase: input.questionsPerPurchase,
      dailyQuota: input.dailyQuota,
      ageRating: input.ageRating,
      minMembers: input.minMembers,
      mode: input.mode,
      isNew: input.isNew,
      isOffer: input.isOffer,
      offerEndsAt: input.offerEndsAt === undefined ? undefined : input.offerEndsAt ? new Date(input.offerEndsAt) : null,
      isActive: input.isActive,
    };
  }

  private listItem(p: PackWithSection, stats: AdminPackStats): AdminPackListItem {
    return {
      id: p.id,
      slug: p.slug,
      emoji: p.emoji,
      name: p.name as AdminI18nText,
      section: sectionRef(p.section),
      priceCoins: p.priceCoins,
      iapProductId: p.iapProductId,
      ageRating: p.ageRating,
      mode: p.mode,
      isSystem: p.isSystem,
      isActive: p.isActive,
      isNew: p.isNew,
      isOffer: p.isOffer,
      order: p.order,
      stats,
    };
  }

  private detailDto(p: PackWithSection, stats: AdminPackStats): AdminPackDetail {
    return {
      id: p.id,
      slug: p.slug,
      sectionId: p.sectionId,
      section: sectionRef(p.section),
      name: p.name as AdminI18nText,
      subtitle: (p.subtitle as AdminI18nText | null) ?? null,
      description: (p.description as AdminI18nText | null) ?? null,
      examples: (p.examples as AdminI18nList | null) ?? null,
      emoji: p.emoji,
      iconUrl: p.iconUrl,
      color: (p.color as string[] | null) ?? null,
      priceCoins: p.priceCoins,
      iapProductId: p.iapProductId,
      questionsPerPurchase: p.questionsPerPurchase,
      dailyQuota: p.dailyQuota,
      ageRating: p.ageRating,
      minMembers: p.minMembers,
      mode: p.mode,
      isSystem: p.isSystem,
      isNew: p.isNew,
      isOffer: p.isOffer,
      offerEndsAt: p.offerEndsAt?.toISOString() ?? null,
      isActive: p.isActive,
      order: p.order,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
      stats,
    };
  }
}

/** Prisma needs DbNull (not JS null) to clear a nullable Json column. */
function jsonOrNull<T>(value: T | null | undefined): T | typeof Prisma.DbNull | undefined {
  return value === null ? Prisma.DbNull : value;
}

function sectionRef(s: PackSection | null) {
  return s ? { id: s.id, key: s.key, name: s.name as AdminI18nText } : null;
}
