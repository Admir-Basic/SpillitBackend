import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { badRequest } from '../../common/errors.js';
import {
  COIN_REASONS,
  PRODUCT_TYPES,
  STORES,
  type AdminEconomyStats,
  type AdminOverview,
  type AdminPurchaseStats,
  type EconomyStatsQuery,
  type PurchaseStatsQuery,
} from './admin-stats.schemas.js';

const DAY_MS = 86_400_000;
const MAX_PERIOD_DAYS = 731;

/** "YYYY-MM-DD" of a Date in UTC. */
export const isoDay = (d: Date): string => d.toISOString().slice(0, 10);
/** Timestamp literal for `::timestamp` casts — DB timestamps are UTC `timestamp without time zone`. */
const ts = (d: Date): string => d.toISOString().replace('T', ' ').replace('Z', '');
const startOfUtcDay = (d: Date): Date => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const money = (n: number): number => Math.round(n * 100) / 100;
const share = (num: number, den: number): number => (den > 0 ? Math.round((num / den) * 10_000) / 10_000 : 0);

export interface Period {
  from: string;
  to: string;
  /** Inclusive start (UTC midnight of `from`). */
  start: Date;
  /** Exclusive end (UTC midnight after `to`). */
  end: Date;
}

/** [from, to] inclusive UTC days; defaults to the last 30 days ending today. */
export function resolvePeriod(q: { from?: string; to?: string }, defaultDays = 30): Period {
  const today = startOfUtcDay(new Date());
  const toDay = q.to ? new Date(`${q.to}T00:00:00Z`) : today;
  const fromDay = q.from ? new Date(`${q.from}T00:00:00Z`) : new Date(toDay.getTime() - (defaultDays - 1) * DAY_MS);
  if (fromDay > toDay) throw badRequest('INVALID_CHOICE', '`from` must not be after `to`');
  if ((toDay.getTime() - fromDay.getTime()) / DAY_MS > MAX_PERIOD_DAYS) {
    throw badRequest('INVALID_CHOICE', `Period is limited to ${MAX_PERIOD_DAYS} days`);
  }
  return { from: isoDay(fromDay), to: isoDay(toDay), start: fromDay, end: new Date(toDay.getTime() + DAY_MS) };
}

interface RevenueAgg {
  key: string | null;
  gross: number;
  refund: number;
  n: number;
  r: number;
}

/**
 * Live dashboard statistics (PLAN §10.1, §10.5) computed with SQL aggregates (DailyStats is not used).
 * Revenue = Σ priceUsd of purchases made in a window − Σ priceUsd of purchases refunded in that window
 * (a refunded purchase keeps its row with status REFUNDED + refundedAt).
 */
@Injectable()
export class AdminStatsService {
  constructor(private readonly prisma: PrismaService) {}

  // ───────────────────────────── Overview ─────────────────────────────

  async overview(days: number, withMoney: boolean): Promise<AdminOverview> {
    const now = new Date();
    const today = startOfUtcDay(now);
    const dayAgo = new Date(now.getTime() - DAY_MS);
    const weekAgo = new Date(now.getTime() - 7 * DAY_MS);
    const monthAgo = new Date(now.getTime() - 30 * DAY_MS);
    const month30Start = new Date(today.getTime() - 29 * DAY_MS);

    const [totals] = await this.prisma.$queryRaw<
      {
        users: number;
        dau: number;
        wau: number;
        mau: number;
        newUsersToday: number;
        activeGroups: number;
        answersToday: number;
        openTickets: number;
        revToday: number;
        rev30: number;
      }[]
    >`
      SELECT
        (SELECT count(*)::int FROM "User" WHERE "deletedAt" IS NULL) AS "users",
        (SELECT count(*)::int FROM "User" WHERE "deletedAt" IS NULL AND "lastSeenAt" >= ${ts(dayAgo)}::timestamp) AS "dau",
        (SELECT count(*)::int FROM "User" WHERE "deletedAt" IS NULL AND "lastSeenAt" >= ${ts(weekAgo)}::timestamp) AS "wau",
        (SELECT count(*)::int FROM "User" WHERE "deletedAt" IS NULL AND "lastSeenAt" >= ${ts(monthAgo)}::timestamp) AS "mau",
        (SELECT count(*)::int FROM "User" WHERE "createdAt" >= ${ts(today)}::timestamp) AS "newUsersToday",
        (SELECT count(DISTINCT q."groupId")::int FROM "Answer" a JOIN "GroupQuestion" q ON q.id = a."groupQuestionId"
          WHERE a."createdAt" >= ${ts(weekAgo)}::timestamp) AS "activeGroups",
        (SELECT count(*)::int FROM "Answer" WHERE "createdAt" >= ${ts(today)}::timestamp) AS "answersToday",
        (SELECT count(*)::int FROM "SupportTicket" WHERE "status" = 'OPEN') AS "openTickets",
        (SELECT COALESCE(sum("priceUsd"), 0)::float8 FROM "Purchase" WHERE "createdAt" >= ${ts(today)}::timestamp)
          - (SELECT COALESCE(sum("priceUsd"), 0)::float8 FROM "Purchase" WHERE "refundedAt" >= ${ts(today)}::timestamp) AS "revToday",
        (SELECT COALESCE(sum("priceUsd"), 0)::float8 FROM "Purchase" WHERE "createdAt" >= ${ts(month30Start)}::timestamp)
          - (SELECT COALESCE(sum("priceUsd"), 0)::float8 FROM "Purchase" WHERE "refundedAt" >= ${ts(month30Start)}::timestamp) AS "rev30"`;

    const seriesStart = new Date(today.getTime() - (days - 1) * DAY_MS);
    const series = await this.prisma.$queryRaw<
      { date: string; registrations: number; answers: number; activeUsers: number; revenue: number }[]
    >`
      WITH days AS (
        SELECT generate_series(${isoDay(seriesStart)}::date, ${isoDay(today)}::date, interval '1 day')::date AS d
      ),
      reg AS (
        SELECT "createdAt"::date AS d, count(*)::int AS n FROM "User"
        WHERE "createdAt" >= ${ts(seriesStart)}::timestamp GROUP BY 1
      ),
      ans AS (
        SELECT "createdAt"::date AS d, count(*)::int AS n, count(DISTINCT "userId")::int AS u FROM "Answer"
        WHERE "createdAt" >= ${ts(seriesStart)}::timestamp GROUP BY 1
      ),
      rev AS (
        SELECT d, sum(v)::float8 AS v FROM (
          SELECT "createdAt"::date AS d, COALESCE("priceUsd", 0) AS v FROM "Purchase"
          WHERE "createdAt" >= ${ts(seriesStart)}::timestamp
          UNION ALL
          SELECT "refundedAt"::date, -COALESCE("priceUsd", 0) FROM "Purchase"
          WHERE "refundedAt" >= ${ts(seriesStart)}::timestamp
        ) x GROUP BY 1
      )
      SELECT to_char(days.d, 'YYYY-MM-DD') AS "date",
        COALESCE(reg.n, 0) AS "registrations",
        COALESCE(ans.n, 0) AS "answers",
        COALESCE(ans.u, 0) AS "activeUsers",
        COALESCE(rev.v, 0)::float8 AS "revenue"
      FROM days
      LEFT JOIN reg ON reg.d = days.d
      LEFT JOIN ans ON ans.d = days.d
      LEFT JOIN rev ON rev.d = days.d
      ORDER BY days.d`;

    return {
      generatedAt: now.toISOString(),
      totals: {
        users: totals!.users,
        dau: totals!.dau,
        wau: totals!.wau,
        mau: totals!.mau,
        newUsersToday: totals!.newUsersToday,
        activeGroups: totals!.activeGroups,
        answersToday: totals!.answersToday,
        openTickets: totals!.openTickets,
        revenueTodayUsd: withMoney ? money(totals!.revToday) : null,
        revenue30dUsd: withMoney ? money(totals!.rev30) : null,
      },
      series: series.map((s) => ({
        date: s.date,
        registrations: s.registrations,
        answers: s.answers,
        activeUsers: s.activeUsers,
        revenueUsd: withMoney ? money(s.revenue) : null,
      })),
      retention: await this.retention(today),
    };
  }

  /** D1/D7/D30 for the last 8 weekly cohorts (weeks start on Monday, UTC). */
  private async retention(today: Date): Promise<AdminOverview['retention']> {
    const weeks = 8;
    // Monday of the current week, minus 7 weeks.
    const dow = (today.getUTCDay() + 6) % 7;
    const start = new Date(today.getTime() - (dow + (weeks - 1) * 7) * DAY_MS);
    const rows = await this.prisma.$queryRaw<
      { week: string; size: number; e1: number; e7: number; e30: number; r1: number; r7: number; r30: number }[]
    >`
      WITH cohort AS (
        SELECT u.id, u."createdAt"::date AS d, date_trunc('week', u."createdAt")::date AS week
        FROM "User" u WHERE u."createdAt" >= ${ts(start)}::timestamp
      ),
      act AS (
        SELECT DISTINCT a."userId", a."createdAt"::date AS d FROM "Answer" a
        WHERE a."createdAt" >= ${ts(start)}::timestamp
      ),
      per_user AS (
        SELECT c.week, c.d,
          EXISTS (SELECT 1 FROM act WHERE act."userId" = c.id AND act.d = c.d + 1) AS r1,
          EXISTS (SELECT 1 FROM act WHERE act."userId" = c.id AND act.d = c.d + 7) AS r7,
          EXISTS (SELECT 1 FROM act WHERE act."userId" = c.id AND act.d = c.d + 30) AS r30
        FROM cohort c
      )
      SELECT to_char(week, 'YYYY-MM-DD') AS "week",
        count(*)::int AS "size",
        count(*) FILTER (WHERE d + 1 <= ${isoDay(today)}::date)::int AS "e1",
        count(*) FILTER (WHERE d + 7 <= ${isoDay(today)}::date)::int AS "e7",
        count(*) FILTER (WHERE d + 30 <= ${isoDay(today)}::date)::int AS "e30",
        count(*) FILTER (WHERE r1 AND d + 1 <= ${isoDay(today)}::date)::int AS "r1",
        count(*) FILTER (WHERE r7 AND d + 7 <= ${isoDay(today)}::date)::int AS "r7",
        count(*) FILTER (WHERE r30 AND d + 30 <= ${isoDay(today)}::date)::int AS "r30"
      FROM per_user GROUP BY week ORDER BY week`;
    const byWeek = new Map(rows.map((r) => [r.week, r]));
    const ratio = (r: number, e: number) => (e > 0 ? share(r, e) : null);
    return Array.from({ length: weeks }, (_, i) => {
      const week = isoDay(new Date(start.getTime() + i * 7 * DAY_MS));
      const r = byWeek.get(week);
      return {
        week,
        size: r?.size ?? 0,
        d1: r ? ratio(r.r1, r.e1) : null,
        d7: r ? ratio(r.r7, r.e7) : null,
        d30: r ? ratio(r.r30, r.e30) : null,
      };
    });
  }

  // ───────────────────────────── Purchases ─────────────────────────────

  async purchases(q: PurchaseStatsQuery): Promise<AdminPurchaseStats> {
    const p = resolvePeriod(q);
    const fee = q.fee;
    const gran = Prisma.raw(`'${q.granularity}'`); // whitelisted by the query schema
    const events = Prisma.sql`
      ev AS (
        SELECT "createdAt" AS at, COALESCE("priceUsd", 0)::float8 AS gross, 0::float8 AS refund, 1 AS n, 0 AS r,
          "store"::text AS store, "country", "productType"::text AS product
        FROM "Purchase" WHERE "createdAt" >= ${ts(p.start)}::timestamp AND "createdAt" < ${ts(p.end)}::timestamp
        UNION ALL
        SELECT "refundedAt", 0::float8, COALESCE("priceUsd", 0)::float8, 0, 1,
          "store"::text, "country", "productType"::text
        FROM "Purchase" WHERE "refundedAt" >= ${ts(p.start)}::timestamp AND "refundedAt" < ${ts(p.end)}::timestamp
      )`;
    const by = (dim: Prisma.Sql) => this.prisma.$queryRaw<RevenueAgg[]>`
      WITH ${events}
      SELECT ${dim} AS "key", sum(gross)::float8 AS "gross", sum(refund)::float8 AS "refund",
        sum(n)::int AS "n", sum(r)::int AS "r"
      FROM ev GROUP BY 1`;

    const [periodRows, buckets, storeRows, countryRows, productRows, packRows, users] = await Promise.all([
      by(Prisma.sql`to_char(date_trunc(${gran}, at), 'YYYY-MM-DD')`),
      this.prisma.$queryRaw<{ period: string }[]>`
        SELECT to_char(s, 'YYYY-MM-DD') AS "period"
        FROM generate_series(date_trunc(${gran}, ${ts(p.start)}::timestamp), ${ts(p.end)}::timestamp - interval '1 day',
          ('1 ' || ${q.granularity})::interval) s`,
      by(Prisma.sql`store`),
      by(Prisma.sql`country`),
      by(Prisma.sql`product`),
      this.prisma.$queryRaw<
        {
          packId: string;
          slug: string;
          name: string | null;
          emoji: string | null;
          total: number;
          coins: number;
          iap: number;
          free: number;
          promo: number;
          iapGross: number;
        }[]
      >`
        SELECT p.id AS "packId", p.slug, COALESCE(p.name->>'en', p.slug) AS "name", p.emoji,
          count(*)::int AS "total",
          count(*) FILTER (WHERE gp."paidWith" = 'COINS')::int AS "coins",
          count(*) FILTER (WHERE gp."paidWith" = 'IAP')::int AS "iap",
          count(*) FILTER (WHERE gp."paidWith" = 'FREE')::int AS "free",
          count(*) FILTER (WHERE gp."paidWith" = 'PROMO')::int AS "promo",
          COALESCE(sum(pu."priceUsd"), 0)::float8 AS "iapGross"
        FROM "GroupPack" gp
        JOIN "Pack" p ON p.id = gp."packId"
        LEFT JOIN "Purchase" pu ON pu.id = gp."purchaseId"
        WHERE gp."boughtAt" >= ${ts(p.start)}::timestamp AND gp."boughtAt" < ${ts(p.end)}::timestamp
        GROUP BY p.id ORDER BY count(*) DESC, p.slug`,
      this.prisma.$queryRaw<{ active: number; paying: number }[]>`
        SELECT
          (SELECT count(*)::int FROM (
            SELECT "userId" FROM "Answer" WHERE "createdAt" >= ${ts(p.start)}::timestamp AND "createdAt" < ${ts(p.end)}::timestamp
            UNION
            SELECT "userId" FROM "Purchase" WHERE "createdAt" >= ${ts(p.start)}::timestamp AND "createdAt" < ${ts(p.end)}::timestamp
          ) x) AS "active",
          (SELECT count(DISTINCT "userId")::int FROM "Purchase"
            WHERE "createdAt" >= ${ts(p.start)}::timestamp AND "createdAt" < ${ts(p.end)}::timestamp) AS "paying"`,
    ]);

    const row = (a: RevenueAgg | undefined) => {
      const gross = a?.gross ?? 0;
      const refund = a?.refund ?? 0;
      const net = gross - refund;
      return {
        grossUsd: money(gross),
        refundsUsd: money(refund),
        netUsd: money(net),
        estimatedNetUsd: money(net * (1 - fee)),
        purchases: a?.n ?? 0,
        refunds: a?.r ?? 0,
      };
    };
    const total = row(
      periodRows.reduce<RevenueAgg>(
        (acc, r) => ({ key: null, gross: acc.gross + r.gross, refund: acc.refund + r.refund, n: acc.n + r.n, r: acc.r + r.r }),
        { key: null, gross: 0, refund: 0, n: 0, r: 0 },
      ),
    );
    const periodMap = new Map(periodRows.map((r) => [r.key, r]));
    const storeMap = new Map(storeRows.map((r) => [r.key, r]));
    const productMap = new Map(productRows.map((r) => [r.key, r]));
    const { active, paying } = users[0]!;
    const net = total.netUsd;

    return {
      from: p.from,
      to: p.to,
      granularity: q.granularity,
      fee,
      summary: {
        ...total,
        activeUsers: active,
        payingUsers: paying,
        arpuUsd: active > 0 ? money(net / active) : 0,
        arppuUsd: paying > 0 ? money(net / paying) : 0,
        payingShare: share(paying, active),
      },
      byPeriod: buckets.map((b) => ({ period: b.period, ...row(periodMap.get(b.period)) })),
      byStore: STORES.map((store) => ({ store, ...row(storeMap.get(store)) })),
      byCountry: countryRows
        .map((r) => ({ country: r.key, ...row(r) }))
        .sort((a, b) => b.grossUsd - a.grossUsd || b.purchases - a.purchases),
      byProductType: PRODUCT_TYPES.map((productType) => ({ productType, ...row(productMap.get(productType)) })),
      packs: packRows.map((r) => ({
        packId: r.packId,
        slug: r.slug,
        name: r.name ?? r.slug,
        emoji: r.emoji,
        total: r.total,
        byPaidWith: { COINS: r.coins, IAP: r.iap, FREE: r.free, PROMO: r.promo },
        iapGrossUsd: money(r.iapGross),
      })),
    };
  }

  // ───────────────────────────── Economy ─────────────────────────────

  async economy(q: EconomyStatsQuery): Promise<AdminEconomyStats> {
    const p = resolvePeriod(q);
    const [aiRows, reasons, balances, top, ads] = await Promise.all([
      this.prisma.aiGeneration.groupBy({
        by: ['status'],
        where: { createdAt: { gte: p.start, lt: p.end } },
        _count: { _all: true },
        _sum: { inputTokens: true, outputTokens: true },
      }),
      this.prisma.$queryRaw<{ reason: string; issued: number; spent: number; n: number }[]>`
        SELECT "reason"::text AS "reason",
          COALESCE(sum("amount") FILTER (WHERE "amount" > 0), 0)::float8 AS "issued",
          COALESCE(-sum("amount") FILTER (WHERE "amount" < 0), 0)::float8 AS "spent",
          count(*)::int AS "n"
        FROM "CoinTransaction"
        WHERE "createdAt" >= ${ts(p.start)}::timestamp AND "createdAt" < ${ts(p.end)}::timestamp
        GROUP BY 1`,
      this.prisma.$queryRaw<{ average: number; total: number; withCoins: number }[]>`
        SELECT COALESCE(avg("coinBalance"), 0)::float8 AS "average",
          COALESCE(sum("coinBalance"), 0)::float8 AS "total",
          count(*) FILTER (WHERE "coinBalance" > 0)::int AS "withCoins"
        FROM "User" WHERE "deletedAt" IS NULL`,
      this.prisma.user.findMany({
        where: { deletedAt: null, totalCoinsEarned: { gt: 0 } },
        orderBy: [{ totalCoinsEarned: 'desc' }, { id: 'asc' }],
        take: 20,
        select: { id: true, displayName: true, totalCoinsEarned: true, coinBalance: true, isPremium: true },
      }),
      this.prisma.$queryRaw<{ date: string; views: number; coins: number }[]>`
        WITH days AS (
          SELECT generate_series(${p.from}::date, ${p.to}::date, interval '1 day')::date AS d
        ),
        ads AS (
          SELECT "createdAt"::date AS d, count(*)::int AS n, COALESCE(sum("amount"), 0)::float8 AS c
          FROM "CoinTransaction"
          WHERE "reason" = 'REWARDED_AD' AND "createdAt" >= ${ts(p.start)}::timestamp AND "createdAt" < ${ts(p.end)}::timestamp
          GROUP BY 1
        )
        SELECT to_char(days.d, 'YYYY-MM-DD') AS "date", COALESCE(ads.n, 0) AS "views", COALESCE(ads.c, 0)::float8 AS "coins"
        FROM days LEFT JOIN ads ON ads.d = days.d ORDER BY days.d`,
    ]);
    const byReason = new Map(reasons.map((r) => [r.reason, r]));
    const rows = COIN_REASONS.map((reason) => {
      const r = byReason.get(reason);
      return { reason, issued: Math.round(r?.issued ?? 0), spent: Math.round(r?.spent ?? 0), transactions: r?.n ?? 0 };
    });
    const aiCount = (status: string) => aiRows.find((r) => r.status === status)?._count._all ?? 0;
    const issued = rows.reduce((s, r) => s + r.issued, 0);
    const spent = rows.reduce((s, r) => s + r.spent, 0);
    const b = balances[0]!;
    return {
      from: p.from,
      to: p.to,
      totals: { issued, spent, net: issued - spent },
      byReason: rows,
      balances: { average: Math.round(b.average * 100) / 100, total: Math.round(b.total), usersWithCoins: b.withCoins },
      topEarners: top.map((u) => ({
        userId: u.id,
        displayName: u.displayName,
        totalCoinsEarned: u.totalCoinsEarned,
        coinBalance: u.coinBalance,
        isPremium: u.isPremium,
      })),
      rewardedAds: ads.map((a) => ({ date: a.date, views: a.views, coins: Math.round(a.coins) })),
      ai: {
        generations: aiRows.reduce((s, r) => s + r._count._all, 0),
        ok: aiCount('OK'),
        failed: aiCount('FAILED'),
        rejected: aiCount('REJECTED'),
        inputTokens: aiRows.reduce((s, r) => s + (r._sum.inputTokens ?? 0), 0),
        outputTokens: aiRows.reduce((s, r) => s + (r._sum.outputTokens ?? 0), 0),
      },
    };
  }
}
