import { Controller, Get, Param } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { GroupAccessService } from '../groups/group-access.service.js';
import { GroupRecap, RecapList } from './recaps.schemas.js';
import { RecapService } from './recap.service.js';

const Id = { schema: z.uuid() };

/** Monthly recaps of a group (PLAN §3.4) — members only. */
@ApiTags('recaps')
@ApiBearerAuth()
@Controller('groups/:id/recaps')
export class RecapsController {
  constructor(
    private readonly recaps: RecapService,
    private readonly access: GroupAccessService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listGroupRecaps', summary: 'All recaps of the group, newest first' })
  @ApiOkResponse({ standardSchema: RecapList })
  async list(@CurrentUser() user: AuthUser, @Param('id', Id) id: string): Promise<RecapList> {
    await this.access.requireMember(id, user.userId);
    return this.recaps.list(id);
  }

  @Get(':recapId')
  @ApiOperation({ operationId: 'getGroupRecap', summary: 'One recap with members resolved (former members → nickname null)' })
  @ApiOkResponse({ standardSchema: GroupRecap })
  async detail(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Param('recapId', Id) recapId: string,
  ): Promise<GroupRecap> {
    await this.access.requireMember(id, user.userId);
    return this.recaps.detail(id, recapId, user.userId);
  }
}
