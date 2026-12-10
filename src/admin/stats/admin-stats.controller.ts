import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { Admin, AdminRoles, AdminTag, CurrentAdmin, FINANCE_ROLES, type AuthAdmin } from '../core/admin-auth.js';
import { AdminStatsService } from './admin-stats.service.js';
import { AdminPurchasesService } from './admin-purchases.service.js';
import {
  AdminEconomyStats,
  AdminOverview,
  AdminPurchaseExport,
  AdminPurchasePage,
  AdminPurchaseStats,
  EconomyStatsQuery,
  OverviewQuery,
  PurchaseExportQuery,
  PurchaseListQuery,
  PurchaseStatsQuery,
} from './admin-stats.schemas.js';

@AdminTag('stats')
@Admin()
@Controller('admin/stats')
export class AdminStatsController {
  constructor(private readonly stats: AdminStatsService) {}

  @Get('overview')
  @ApiOperation({
    operationId: 'adminStatsOverview',
    summary: 'KPI cards + daily series + retention cohorts (revenue fields are null without finance access)',
  })
  @ApiOkResponse({ standardSchema: AdminOverview })
  overview(@CurrentAdmin() admin: AuthAdmin, @Query({ schema: OverviewQuery }) query: OverviewQuery): Promise<AdminOverview> {
    return this.stats.overview(query.days, FINANCE_ROLES.includes(admin.role));
  }

  @Get('purchases')
  @AdminRoles(...FINANCE_ROLES)
  @ApiOperation({ operationId: 'adminStatsPurchases', summary: 'Revenue by period/store/country/product, pack unlocks, ARPU' })
  @ApiOkResponse({ standardSchema: AdminPurchaseStats })
  purchases(@Query({ schema: PurchaseStatsQuery }) query: PurchaseStatsQuery): Promise<AdminPurchaseStats> {
    return this.stats.purchases(query);
  }

  @Get('economy')
  @AdminRoles(...FINANCE_ROLES)
  @ApiOperation({ operationId: 'adminStatsEconomy', summary: 'Coins issued vs spent per reason, balances, top earners, rewarded ads' })
  @ApiOkResponse({ standardSchema: AdminEconomyStats })
  economy(@Query({ schema: EconomyStatsQuery }) query: EconomyStatsQuery): Promise<AdminEconomyStats> {
    return this.stats.economy(query);
  }
}

@AdminTag('purchases')
@Admin(...FINANCE_ROLES)
@Controller('admin/purchases')
export class AdminPurchasesController {
  constructor(private readonly purchases: AdminPurchasesService) {}

  @Get()
  @ApiOperation({ operationId: 'adminListPurchases' })
  @ApiOkResponse({ standardSchema: AdminPurchasePage })
  list(@Query({ schema: PurchaseListQuery }) query: PurchaseListQuery): Promise<AdminPurchasePage> {
    return this.purchases.list(query);
  }

  @Get('export')
  @ApiOperation({ operationId: 'adminExportPurchases', summary: 'Same filters as the table, as CSV (max 50 000 rows)' })
  @ApiOkResponse({ standardSchema: AdminPurchaseExport })
  export(@Query({ schema: PurchaseExportQuery }) query: PurchaseExportQuery): Promise<AdminPurchaseExport> {
    return this.purchases.export(query);
  }
}
