import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { z } from 'zod';
import { OkResponse } from '../../me/me.schemas.js';
import { Admin, AdminTag, CurrentAdmin, type AuthAdmin } from '../core/admin-auth.js';
import { AdminConfigService } from './admin-config.service.js';
import { AdminBroadcastsService } from './admin-broadcasts.service.js';
import {
  AdminBroadcast,
  AdminBroadcastPage,
  AdminConfigSection,
  AdminConfigState,
  BroadcastAudienceCount,
  BroadcastAudienceRequest,
  BroadcastListQuery,
  CreateBroadcastRequest,
  UpdateBroadcastRequest,
  UpdateConfigSectionRequest,
} from './admin-ops.schemas.js';

const Id = { schema: z.uuid() };
const Section = { schema: AdminConfigSection };

/** PLAN §10.8 — AppConfig editor, roles OWNER, ADMIN. Changes apply to GET /v1/config immediately. */
@AdminTag('ops')
@Admin('ADMIN')
@Controller('admin/config')
export class AdminConfigController {
  constructor(private readonly config: AdminConfigService) {}

  @Get()
  @ApiOperation({ operationId: 'adminGetConfig', summary: 'Defaults, stored overrides and the effective /v1/config' })
  @ApiOkResponse({ standardSchema: AdminConfigState })
  get(): Promise<AdminConfigState> {
    return this.config.state();
  }

  @Put(':section')
  @ApiOperation({ operationId: 'adminUpdateConfigSection', summary: 'Override one section (400 INVALID_CHOICE with `issues`)' })
  @ApiOkResponse({ standardSchema: AdminConfigState })
  update(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('section', Section) section: AdminConfigSection,
    @Body({ schema: UpdateConfigSectionRequest }) body: UpdateConfigSectionRequest,
  ): Promise<AdminConfigState> {
    return this.config.update(admin.adminId, section, body.value);
  }

  @Delete(':section')
  @ApiOperation({ operationId: 'adminResetConfigSection', summary: 'Remove the override (back to defaults)' })
  @ApiOkResponse({ standardSchema: AdminConfigState })
  reset(@CurrentAdmin() admin: AuthAdmin, @Param('section', Section) section: AdminConfigSection): Promise<AdminConfigState> {
    return this.config.reset(admin.adminId, section);
  }
}

/** PLAN §10.8 — push broadcasts, roles OWNER, ADMIN. */
@AdminTag('ops')
@Admin('ADMIN')
@Controller('admin/broadcasts')
export class AdminBroadcastsController {
  constructor(private readonly broadcasts: AdminBroadcastsService) {}

  @Get()
  @ApiOperation({ operationId: 'adminListBroadcasts' })
  @ApiOkResponse({ standardSchema: AdminBroadcastPage })
  list(@Query({ schema: BroadcastListQuery }) query: BroadcastListQuery): Promise<AdminBroadcastPage> {
    return this.broadcasts.list(query);
  }

  @Post()
  @ApiOperation({ operationId: 'adminCreateBroadcast', summary: 'Without scheduledAt it is a draft (send with send-now)' })
  @ApiOkResponse({ standardSchema: AdminBroadcast })
  create(@CurrentAdmin() admin: AuthAdmin, @Body({ schema: CreateBroadcastRequest }) body: CreateBroadcastRequest): Promise<AdminBroadcast> {
    return this.broadcasts.create(admin.adminId, body);
  }

  @Get(':broadcastId')
  @ApiOperation({ operationId: 'adminGetBroadcast' })
  @ApiOkResponse({ standardSchema: AdminBroadcast })
  get(@Param('broadcastId', Id) id: string): Promise<AdminBroadcast> {
    return this.broadcasts.get(id);
  }

  @Patch(':broadcastId')
  @ApiOperation({ operationId: 'adminUpdateBroadcast', summary: 'Edit text / audience / schedule of an unsent broadcast (409 INVALID_STATE once sent)' })
  @ApiOkResponse({ standardSchema: AdminBroadcast })
  update(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('broadcastId', Id) id: string,
    @Body({ schema: UpdateBroadcastRequest }) body: UpdateBroadcastRequest,
  ): Promise<AdminBroadcast> {
    return this.broadcasts.update(admin.adminId, id, body);
  }

  @Post('preview-audience')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminPreviewBroadcastAudience', summary: 'How many users the audience reaches' })
  @ApiOkResponse({ standardSchema: BroadcastAudienceCount })
  async previewAudience(@Body({ schema: BroadcastAudienceRequest }) body: BroadcastAudienceRequest): Promise<BroadcastAudienceCount> {
    return { count: await this.broadcasts.audienceCount(body.audience) };
  }

  @Post(':broadcastId/send-now')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminSendBroadcastNow', summary: 'Queue the pushes now (409 INVALID_STATE if already sent)' })
  @ApiOkResponse({ standardSchema: AdminBroadcast })
  sendNow(@CurrentAdmin() admin: AuthAdmin, @Param('broadcastId', Id) id: string): Promise<AdminBroadcast> {
    return this.broadcasts.sendNow(admin.adminId, id);
  }

  @Delete(':broadcastId')
  @ApiOperation({ operationId: 'adminDeleteBroadcast', summary: 'Only unsent broadcasts' })
  @ApiOkResponse({ standardSchema: OkResponse })
  async remove(@CurrentAdmin() admin: AuthAdmin, @Param('broadcastId', Id) id: string): Promise<OkResponse> {
    await this.broadcasts.remove(admin.adminId, id);
    return { ok: true };
  }
}
