import { Controller, Get, Param } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { GroupAccessService } from '../groups/group-access.service.js';
import { MemberCard, WeeklyAwards, WeeklyAwardsList } from './awards.schemas.js';
import { AwardsService } from './awards.service.js';
import { MemberCardService } from './member-card.service.js';

const Id = { schema: z.uuid() };

/** Weekly awards of a group (PLAN §3.10) — members only. */
@ApiTags('awards')
@ApiBearerAuth()
@Controller('groups/:id/awards')
export class AwardsController {
  constructor(
    private readonly awards: AwardsService,
    private readonly access: GroupAccessService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listWeeklyAwards', summary: 'Weekly awards of the last 12 weeks that have them, newest first' })
  @ApiOkResponse({ standardSchema: WeeklyAwardsList })
  async list(@CurrentUser() user: AuthUser, @Param('id', Id) id: string): Promise<WeeklyAwardsList> {
    await this.access.requireMember(id, user.userId);
    return this.awards.list(id);
  }

  @Get(':awardId')
  @ApiOperation({ operationId: 'getWeeklyAward', summary: 'Awards of one week with members resolved (former members → nickname null)' })
  @ApiOkResponse({ standardSchema: WeeklyAwards })
  async detail(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Param('awardId', Id) awardId: string,
  ): Promise<WeeklyAwards> {
    await this.access.requireMember(id, user.userId);
    return this.awards.detail(id, awardId);
  }
}

/** Member card (PLAN §3.11): a member's profile inside the group — members only. */
@ApiTags('awards')
@ApiBearerAuth()
@Controller('groups/:id/members')
export class MemberCardController {
  constructor(private readonly cards: MemberCardService) {}

  @Get(':userId/card')
  @ApiOperation({ operationId: 'getMemberCard', summary: 'Stats, "most often picked for" and titles of one current member' })
  @ApiOkResponse({ standardSchema: MemberCard })
  card(@CurrentUser() user: AuthUser, @Param('id', Id) id: string, @Param('userId', Id) userId: string): Promise<MemberCard> {
    return this.cards.card(id, userId, user.userId);
  }
}
