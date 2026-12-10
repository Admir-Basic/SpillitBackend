import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { z } from 'zod';
import { Admin, AdminTag, CurrentAdmin, type AuthAdmin } from '../core/admin-auth.js';
import { AdminGroupsService } from './admin-groups.service.js';
import {
  AdminGenerateAwardsResult,
  AdminGenerateRecapResult,
  AdminGrantPackRequest,
  AdminGrantPackResult,
  AdminGroupDetail,
  AdminGroupPage,
  AdminGroupsQuery,
} from './admin-groups.schemas.js';
import { AdminOk } from './admin-users.schemas.js';

const Id = { schema: z.uuid() };

/** PLAN §10.3 — OWNER, ADMIN, SUPPORT. */
@AdminTag('groups')
@Admin('ADMIN', 'SUPPORT')
@Controller('admin/groups')
export class AdminGroupsController {
  constructor(private readonly groups: AdminGroupsService) {}

  @Get()
  @ApiOperation({ operationId: 'adminListGroups', summary: 'Groups table (search, filters, sort, page)' })
  @ApiOkResponse({ standardSchema: AdminGroupPage })
  list(@Query({ schema: AdminGroupsQuery }) query: AdminGroupsQuery): Promise<AdminGroupPage> {
    return this.groups.list(query);
  }

  @Get(':groupId')
  @ApiOperation({ operationId: 'adminGetGroup', summary: 'Group detail: members, recent questions (aggregate results), packs, reports' })
  @ApiOkResponse({ standardSchema: AdminGroupDetail })
  detail(@Param('groupId', Id) id: string): Promise<AdminGroupDetail> {
    return this.groups.detail(id);
  }

  @Delete(':groupId')
  @ApiOperation({ operationId: 'adminDeleteGroup', summary: 'Soft delete (like the app)' })
  @ApiOkResponse({ standardSchema: AdminOk })
  remove(@CurrentAdmin() admin: AuthAdmin, @Param('groupId', Id) id: string): Promise<AdminOk> {
    return this.groups.remove(id, admin);
  }

  @Post(':groupId/packs')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminGrantGroupPack', summary: 'Give a pack for free (paidWith FREE)' })
  @ApiOkResponse({ standardSchema: AdminGrantPackResult })
  grantPack(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('groupId', Id) id: string,
    @Body({ schema: AdminGrantPackRequest }) body: AdminGrantPackRequest,
  ): Promise<AdminGrantPackResult> {
    return this.groups.grantPack(id, body.packSlug, admin);
  }

  /** For testing the recap (PLAN §3.4): last 30 days ending today (group-local), regenerated in place, push sent. */
  @Post(':groupId/recap')
  @HttpCode(200)
  @Admin('ADMIN')
  @ApiOperation({ operationId: 'adminGenerateGroupRecap', summary: 'Generate the monthly recap now (last 30 days) and push it' })
  @ApiOkResponse({ standardSchema: AdminGenerateRecapResult })
  generateRecap(@CurrentAdmin() admin: AuthAdmin, @Param('groupId', Id) id: string): Promise<AdminGenerateRecapResult> {
    return this.groups.generateRecap(id, admin);
  }

  /** For testing the weekly awards (PLAN §3.10): the current week so far, regenerated in place, push sent. */
  @Post(':groupId/awards')
  @HttpCode(200)
  @Admin('ADMIN')
  @ApiOperation({ operationId: 'adminGenerateGroupAwards', summary: 'Generate the weekly awards now (current week so far) and push them' })
  @ApiOkResponse({ standardSchema: AdminGenerateAwardsResult })
  generateAwards(@CurrentAdmin() admin: AuthAdmin, @Param('groupId', Id) id: string): Promise<AdminGenerateAwardsResult> {
    return this.groups.generateAwards(id, admin);
  }
}
