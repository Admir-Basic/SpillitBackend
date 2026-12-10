import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { badRequest, conflict, notFound } from '../../common/errors.js';
import { pickText } from '../../common/i18n.js';
import type { AuthAdmin } from '../core/admin-auth.js';
import { AuditService } from '../core/audit.service.js';
import type {
  AdminCreatePromoCodeRequest,
  AdminPromoCode,
  AdminPromoCodePage,
  AdminPromoCodesQuery,
  AdminPromoRedemptionPage,
  AdminPromoRedemptionsQuery,
  AdminUpdatePromoCodeRequest,
} from './admin-promo.schemas.js';
import { iso, isoOrNull } from './admin-users.service.js';

const promoInclude = { pack: { select: { id: true, slug: true, name: true } } } as const;
type PromoRow = Prisma.PromoCodeGetPayload<{ include: typeof promoInclude }>;

function toPromo(p: PromoRow, now = new Date()): AdminPromoCode {
  return {
    id: p.id,
    code: p.code,
    coins: p.coins,
    pack: p.pack ? { id: p.pack.id, slug: p.pack.slug, name: pickText(p.pack.name, 'en') } : null,
    premium: p.premium,
    maxUses: p.maxUses,
    usedCount: p.usedCount,
    expiresAt: isoOrNull(p.expiresAt),
    active: (!p.expiresAt || p.expiresAt > now) && p.usedCount < p.maxUses,
    createdAt: iso(p.createdAt),
  };
}

/** Promo codes (PLAN §7.1, §10.8): CRUD + redemptions. Redeeming stays in the app's PromoService. */
@Injectable()
export class AdminPromoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(q: AdminPromoCodesQuery): Promise<AdminPromoCodePage> {
    const and: Prisma.PromoCodeWhereInput[] = [];
    if (q.q) and.push({ code: { contains: q.q, mode: 'insensitive' } });
    const where: Prisma.PromoCodeWhereInput = and.length ? { AND: and } : {};
    if (q.status) {
      // usedCount < maxUses compares two columns → filter on ids from SQL.
      const rows = await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM "PromoCode" WHERE ("expiresAt" IS NULL OR "expiresAt" > now()) AND "usedCount" < "maxUses"`;
      const ids = rows.map((r) => r.id);
      and.push(q.status === 'active' ? { id: { in: ids } } : { id: { notIn: ids } });
      where.AND = and;
    }
    const [total, rows] = await Promise.all([
      this.prisma.promoCode.count({ where }),
      this.prisma.promoCode.findMany({
        where,
        include: promoInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
    ]);
    return { items: rows.map((p) => toPromo(p)), total, page: q.page, pageSize: q.pageSize };
  }

  async get(id: string): Promise<AdminPromoCode> {
    const p = await this.prisma.promoCode.findUnique({ where: { id }, include: promoInclude });
    if (!p) throw notFound('Promo code not found');
    return toPromo(p);
  }

  async create(input: AdminCreatePromoCodeRequest, admin: AuthAdmin): Promise<AdminPromoCode> {
    const code = input.code.toUpperCase();
    // The app redeems case-insensitively (upper(code)), so codes must be unique ignoring case.
    const clash = await this.prisma.promoCode.findFirst({ where: { code: { equals: code, mode: 'insensitive' } }, select: { id: true } });
    if (clash) throw conflict('ALREADY_EXISTS', 'A promo code with this code already exists');
    let packId: string | null = null;
    if (input.packSlug) {
      const pack = await this.prisma.pack.findUnique({ where: { slug: input.packSlug }, select: { id: true, isSystem: true } });
      if (!pack || pack.isSystem) throw notFound('Pack not found');
      packId = pack.id;
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const p = await tx.promoCode.create({
          data: {
            code,
            coins: input.coins ?? null,
            packId,
            premium: input.premium,
            maxUses: input.maxUses,
            expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
          },
          include: promoInclude,
        });
        await this.audit.log(
          admin.adminId,
          'promo.create',
          'promoCode',
          p.id,
          { code, coins: p.coins, packSlug: input.packSlug ?? null, premium: p.premium, maxUses: p.maxUses, expiresAt: input.expiresAt ?? null },
          tx,
        );
        return toPromo(p);
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw conflict('ALREADY_EXISTS', 'A promo code with this code already exists');
      }
      throw e;
    }
  }

  async update(id: string, input: AdminUpdatePromoCodeRequest, admin: AuthAdmin): Promise<AdminPromoCode> {
    const before = await this.prisma.promoCode.findUnique({ where: { id } });
    if (!before) throw notFound('Promo code not found');
    const data: Prisma.PromoCodeUpdateInput = {};
    if (input.maxUses !== undefined) {
      if (input.maxUses < before.usedCount) {
        throw badRequest('INVALID_STATE', `maxUses can't be below usedCount (${before.usedCount})`);
      }
      data.maxUses = input.maxUses;
    }
    if (input.expiresAt !== undefined) data.expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
    if (input.active === false) data.expiresAt = new Date();
    if (input.active === true && input.expiresAt === undefined && before.expiresAt && before.expiresAt <= new Date()) {
      data.expiresAt = null;
    }

    return this.prisma.$transaction(async (tx) => {
      const p = await tx.promoCode.update({ where: { id }, data, include: promoInclude });
      await this.audit.log(
        admin.adminId,
        'promo.update',
        'promoCode',
        id,
        {
          before: { maxUses: before.maxUses, expiresAt: isoOrNull(before.expiresAt) },
          after: { maxUses: p.maxUses, expiresAt: isoOrNull(p.expiresAt) },
        },
        tx,
      );
      return toPromo(p);
    });
  }

  async remove(id: string, admin: AuthAdmin): Promise<{ ok: true }> {
    await this.prisma.$transaction(async (tx) => {
      const [p] = await tx.$queryRaw<{ code: string; usedCount: number }[]>`
        SELECT code, "usedCount" FROM "PromoCode" WHERE id = ${id}::uuid FOR UPDATE`;
      if (!p) throw notFound('Promo code not found');
      const redemptions = await tx.promoRedemption.count({ where: { promoCodeId: id } });
      if (p.usedCount > 0 || redemptions > 0) {
        throw conflict('INVALID_STATE', 'A used promo code can only be deactivated, not deleted');
      }
      await tx.promoCode.delete({ where: { id } });
      await this.audit.log(admin.adminId, 'promo.delete', 'promoCode', id, { code: p.code }, tx);
    });
    return { ok: true };
  }

  async redemptions(id: string, q: AdminPromoRedemptionsQuery): Promise<AdminPromoRedemptionPage> {
    const exists = await this.prisma.promoCode.count({ where: { id } });
    if (!exists) throw notFound('Promo code not found');
    const where = { promoCodeId: id };
    const [total, rows] = await Promise.all([
      this.prisma.promoRedemption.count({ where }),
      this.prisma.promoRedemption.findMany({
        where,
        include: { user: { select: { id: true, displayName: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
    ]);
    return {
      items: rows.map((r) => ({ id: r.id, user: { id: r.user.id, displayName: r.user.displayName }, createdAt: iso(r.createdAt) })),
      total,
      page: q.page,
      pageSize: q.pageSize,
    };
  }
}
