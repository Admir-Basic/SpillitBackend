import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { GroupPacksResponse, PackDetail, UnlockPackRequest, UnlockPackResult } from './packs.schemas.js';
import { PacksService } from './packs.service.js';

const Id = { schema: z.uuid() };
const Slug = { schema: z.string().min(1).max(64) };

@ApiTags('packs')
@ApiBearerAuth()
@Controller('groups/:id/packs')
export class PacksController {
  constructor(private readonly packs: PacksService) {}

  @Get()
  @ApiOperation({ operationId: 'listGroupPacks', summary: 'Packs tab: catalog per section + bought packs (PLAN §4.6)' })
  @ApiOkResponse({ standardSchema: GroupPacksResponse })
  list(@CurrentUser() user: AuthUser, @Param('id', Id) id: string): Promise<GroupPacksResponse> {
    return this.packs.list(id, user.userId);
  }

  @Get(':slug')
  @ApiOperation({ operationId: 'getGroupPack', summary: 'Pack detail with examples' })
  @ApiOkResponse({ standardSchema: PackDetail })
  detail(@CurrentUser() user: AuthUser, @Param('id', Id) id: string, @Param('slug', Slug) slug: string): Promise<PackDetail> {
    return this.packs.detail(id, slug, user.userId);
  }

  @Post(':slug/unlock')
  @HttpCode(200)
  @ApiOperation({ operationId: 'unlockGroupPack', summary: 'Unlock with coins (or free starter) for the whole group' })
  @ApiOkResponse({ standardSchema: UnlockPackResult })
  unlock(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Param('slug', Slug) slug: string,
    @Body({ schema: UnlockPackRequest }) body: UnlockPackRequest,
  ): Promise<UnlockPackResult> {
    return this.packs.unlock(id, slug, user.userId, body);
  }
}
