import { Controller, Get, Param } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { GroupAccessService } from '../groups/group-access.service.js';
import { GroupYearRecap, YearRecapList } from './year-recap.schemas.js';
import { YearRecapService } from './year-recap.service.js';

const Id = { schema: z.uuid() };

/**
 * Year in review of a group (PLAN §3.16) — members only. Separate from /groups/:id/recaps so that app versions which
 * only know the monthly recap never get a year recap in their list.
 */
@ApiTags('recaps')
@ApiBearerAuth()
@Controller('groups/:id/year-recaps')
export class YearRecapsController {
  constructor(
    private readonly recaps: YearRecapService,
    private readonly access: GroupAccessService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listGroupYearRecaps', summary: 'Year-in-review recaps of the group, newest first' })
  @ApiOkResponse({ standardSchema: YearRecapList })
  async list(@CurrentUser() user: AuthUser, @Param('id', Id) id: string): Promise<YearRecapList> {
    await this.access.requireMember(id, user.userId);
    return this.recaps.list(id);
  }

  @Get(':recapId')
  @ApiOperation({ operationId: 'getGroupYearRecap', summary: 'One year recap with members resolved (former members → nickname null)' })
  @ApiOkResponse({ standardSchema: GroupYearRecap })
  async detail(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Param('recapId', Id) recapId: string,
  ): Promise<GroupYearRecap> {
    await this.access.requireMember(id, user.userId);
    return this.recaps.detail(id, recapId, user.userId);
  }
}
