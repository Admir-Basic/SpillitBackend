import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type {
  AdminPurchaseExport,
  AdminPurchasePage,
  AdminPurchaseRow,
  PurchaseExportQuery,
  PurchaseListQuery,
} from './admin-stats.schemas.js';
import { isoDay } from './admin-stats.service.js';

const DAY_MS = 86_400_000;
const EXPORT_LIMIT = 50_000;

type PurchaseWithUser = Prisma.PurchaseGetPayload<{ include: { user: { select: { displayName: true } } } }>;

const num = (d: Prisma.Decimal | null): number | null => (d === null ? null : Number(d.toString()));

function toRow(p: PurchaseWithUser): AdminPurchaseRow {
  return {
    id: p.id,
    createdAt: p.createdAt.toISOString(),
    userId: p.userId,
    userDisplayName: p.user.displayName,
    groupId: p.groupId,
    store: p.store,
    productId: p.productId,
    productType: p.productType,
    transactionId: p.transactionId,
    priceAmount: num(p.priceAmount),
    currency: p.currency,
    priceUsd: num(p.priceUsd),
    country: p.country,
    status: p.status,
    refundedAt: p.refundedAt?.toISOString() ?? null,
  };
}

function where(q: PurchaseExportQuery): Prisma.PurchaseWhereInput {
  const createdAt: Prisma.DateTimeFilter = {};
  if (q.from) createdAt.gte = new Date(`${q.from}T00:00:00Z`);
  if (q.to) createdAt.lt = new Date(new Date(`${q.to}T00:00:00Z`).getTime() + DAY_MS);
  return {
    ...(q.from || q.to ? { createdAt } : {}),
    ...(q.status ? { status: q.status } : {}),
    ...(q.store ? { store: q.store } : {}),
    ...(q.productType ? { productType: q.productType } : {}),
    ...(q.userId ? { userId: q.userId } : {}),
    ...(q.q
      ? {
          OR: [
            { transactionId: { contains: q.q, mode: 'insensitive' } },
            { productId: { contains: q.q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
}

function orderBy(sort: PurchaseExportQuery['sort']): Prisma.PurchaseOrderByWithRelationInput[] {
  const [field, dir] = sort.split('_') as ['createdAt' | 'priceUsd', 'asc' | 'desc'];
  return field === 'priceUsd'
    ? [{ priceUsd: { sort: dir, nulls: 'last' } }, { createdAt: 'desc' }]
    : [{ createdAt: dir }, { id: dir }];
}

const CSV_COLUMNS: (keyof AdminPurchaseRow)[] = [
  'id',
  'createdAt',
  'userId',
  'userDisplayName',
  'groupId',
  'store',
  'productId',
  'productType',
  'transactionId',
  'priceAmount',
  'currency',
  'priceUsd',
  'country',
  'status',
  'refundedAt',
];

function csvCell(v: string | number | null): string {
  if (v === null) return '';
  const s = typeof v === 'number' ? v.toString() : v;
  // Quote when needed; neutralise spreadsheet formulas (CSV injection).
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** Purchases table + CSV export for the dashboard (PLAN §10.5, finance roles only). */
@Injectable()
export class AdminPurchasesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(q: PurchaseListQuery): Promise<AdminPurchasePage> {
    const w = where(q);
    const [total, rows] = await Promise.all([
      this.prisma.purchase.count({ where: w }),
      this.prisma.purchase.findMany({
        where: w,
        orderBy: orderBy(q.sort),
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: { user: { select: { displayName: true } } },
      }),
    ]);
    return { items: rows.map(toRow), page: q.page, pageSize: q.pageSize, total };
  }

  async export(q: PurchaseExportQuery): Promise<AdminPurchaseExport> {
    const rows = await this.prisma.purchase.findMany({
      where: where(q),
      orderBy: orderBy(q.sort),
      take: EXPORT_LIMIT,
      include: { user: { select: { displayName: true } } },
    });
    const lines = [CSV_COLUMNS.join(',')];
    for (const p of rows.map(toRow)) lines.push(CSV_COLUMNS.map((c) => csvCell(p[c])).join(','));
    return { filename: `purchases-${isoDay(new Date())}.csv`, content: `${lines.join('\n')}\n`, rows: rows.length };
  }
}
