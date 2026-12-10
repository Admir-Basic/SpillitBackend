import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { z } from 'zod';
import { Admin, AdminTag, CurrentAdmin, type AuthAdmin } from '../core/admin-auth.js';
import { AdminUsersService } from './admin-users.service.js';
import {
  AdminAdjustCoinsRequest,
  AdminBanRequest,
  AdminCoinsResult,
  AdminOk,
  AdminSetPremiumRequest,
  AdminUserDetail,
  AdminUserPage,
  AdminUserPushRequest,
  AdminUsersQuery,
} from './admin-users.schemas.js';

const Id = { schema: z.uuid() };

/** PLAN §10.2 — OWNER, ADMIN, SUPPORT (money fields only for FINANCE_ROLES). */
@AdminTag('users')
@Admin('ADMIN', 'SUPPORT')
@Controller('admin/users')
export class AdminUsersController {
  constructor(private readonly users: AdminUsersService) {}

  @Get()
  @ApiOperation({ operationId: 'adminListUsers', summary: 'Users table (search, filters, sort, page)' })
  @ApiOkResponse({ standardSchema: AdminUserPage })
  list(@CurrentAdmin() admin: AuthAdmin, @Query({ schema: AdminUsersQuery }) query: AdminUsersQuery): Promise<AdminUserPage> {
    return this.users.list(query, admin);
  }

  @Get(':userId')
  @ApiOperation({ operationId: 'adminGetUser', summary: 'User detail: profile, devices, groups, ledger, purchases, tickets, reports' })
  @ApiOkResponse({ standardSchema: AdminUserDetail })
  detail(@CurrentAdmin() admin: AuthAdmin, @Param('userId', Id) id: string): Promise<AdminUserDetail> {
    return this.users.detail(id, admin);
  }

  @Post(':userId/coins')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminAdjustUserCoins', summary: 'Add / remove coins (ledger ADMIN_ADJUSTMENT, idempotent)' })
  @ApiOkResponse({ standardSchema: AdminCoinsResult })
  coins(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('userId', Id) id: string,
    @Body({ schema: AdminAdjustCoinsRequest }) body: AdminAdjustCoinsRequest,
  ): Promise<AdminCoinsResult> {
    return this.users.adjustCoins(id, body, admin);
  }

  @Post(':userId/premium')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminSetUserPremium', summary: 'Grant (source ADMIN) or revoke premium profile' })
  @ApiOkResponse({ standardSchema: AdminUserDetail })
  premium(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('userId', Id) id: string,
    @Body({ schema: AdminSetPremiumRequest }) body: AdminSetPremiumRequest,
  ): Promise<AdminUserDetail> {
    return this.users.setPremium(id, body.grant, admin);
  }

  @Post(':userId/ban')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminBanUser', summary: 'Ban + revoke all sessions' })
  @ApiOkResponse({ standardSchema: AdminUserDetail })
  ban(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('userId', Id) id: string,
    @Body({ schema: AdminBanRequest }) body: AdminBanRequest,
  ): Promise<AdminUserDetail> {
    return this.users.ban(id, body.reason, admin);
  }

  @Post(':userId/unban')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminUnbanUser' })
  @ApiOkResponse({ standardSchema: AdminUserDetail })
  unban(@CurrentAdmin() admin: AuthAdmin, @Param('userId', Id) id: string): Promise<AdminUserDetail> {
    return this.users.unban(id, admin);
  }

  @Delete(':userId')
  @ApiOperation({ operationId: 'adminDeleteUser', summary: 'Soft delete: anonymise, revoke sessions, leave groups' })
  @ApiOkResponse({ standardSchema: AdminUserDetail })
  remove(@CurrentAdmin() admin: AuthAdmin, @Param('userId', Id) id: string): Promise<AdminUserDetail> {
    return this.users.remove(id, admin);
  }

  @Post(':userId/push')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminSendUserPush', summary: 'Push to one user (kind broadcast)' })
  @ApiOkResponse({ standardSchema: AdminOk })
  push(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('userId', Id) id: string,
    @Body({ schema: AdminUserPushRequest }) body: AdminUserPushRequest,
  ): Promise<AdminOk> {
    return this.users.sendPush(id, body.title, body.body, admin);
  }
}
