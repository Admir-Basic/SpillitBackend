import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { CreateQuickGameRequest, QuickGameState, QuickOverview, SetQuickGuestsRequest } from './quick.schemas.js';
import { QuickGameService } from './quick-game.service.js';

const Id = { schema: z.uuid() };

/** Quick game (PLAN §3.7). Answers go through the normal POST /groups/:id/questions/:qid/answer. */
@ApiTags('quick')
@ApiBearerAuth()
@Controller('groups/:id/quick')
export class QuickController {
  constructor(private readonly quick: QuickGameService) {}

  @Get()
  @ApiOperation({ operationId: 'getQuickOverview', summary: 'Quick game: active game, playable packs, recent games' })
  @ApiOkResponse({ standardSchema: QuickOverview })
  overview(@CurrentUser() user: AuthUser, @Param('id', Id) id: string): Promise<QuickOverview> {
    return this.quick.overview(id, user.userId);
  }

  @Post()
  @HttpCode(200)
  @ApiOperation({ operationId: 'createQuickGame', summary: 'Group admin opens a quick game lobby (push to members)' })
  @ApiOkResponse({ standardSchema: QuickGameState })
  create(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Body({ schema: CreateQuickGameRequest }) body: CreateQuickGameRequest,
  ): Promise<QuickGameState> {
    return this.quick.create(id, user.userId, body);
  }

  @Get(':gameId')
  @ApiOperation({ operationId: 'getQuickGame', summary: 'Quick game state (current question, summary when finished)' })
  @ApiOkResponse({ standardSchema: QuickGameState })
  get(@CurrentUser() user: AuthUser, @Param('id', Id) id: string, @Param('gameId', Id) gameId: string): Promise<QuickGameState> {
    return this.quick.get(id, gameId, user.userId);
  }

  @Post(':gameId/join')
  @HttpCode(200)
  @ApiOperation({ operationId: 'joinQuickGame', summary: 'Join (lobby or mid-game)' })
  @ApiOkResponse({ standardSchema: QuickGameState })
  join(@CurrentUser() user: AuthUser, @Param('id', Id) id: string, @Param('gameId', Id) gameId: string): Promise<QuickGameState> {
    return this.quick.join(id, gameId, user.userId);
  }

  @Post(':gameId/start')
  @HttpCode(200)
  @ApiOperation({ operationId: 'startQuickGame', summary: 'Admin: start — question 1 opens' })
  @ApiOkResponse({ standardSchema: QuickGameState })
  start(@CurrentUser() user: AuthUser, @Param('id', Id) id: string, @Param('gameId', Id) gameId: string): Promise<QuickGameState> {
    return this.quick.start(id, gameId, user.userId);
  }

  @Post(':gameId/reveal')
  @HttpCode(200)
  @ApiOperation({ operationId: 'revealQuickQuestion', summary: 'Admin: close the current question early (results for all)' })
  @ApiOkResponse({ standardSchema: QuickGameState })
  reveal(@CurrentUser() user: AuthUser, @Param('id', Id) id: string, @Param('gameId', Id) gameId: string): Promise<QuickGameState> {
    return this.quick.reveal(id, gameId, user.userId);
  }

  @Post(':gameId/next')
  @HttpCode(200)
  @ApiOperation({ operationId: 'nextQuickQuestion', summary: 'Admin: next question (current must be closed); finishes after the last' })
  @ApiOkResponse({ standardSchema: QuickGameState })
  next(@CurrentUser() user: AuthUser, @Param('id', Id) id: string, @Param('gameId', Id) gameId: string): Promise<QuickGameState> {
    return this.quick.next(id, gameId, user.userId);
  }

  @Post(':gameId/end')
  @HttpCode(200)
  @ApiOperation({ operationId: 'endQuickGame', summary: 'Admin: end now (FINISHED, or CANCELLED from the lobby)' })
  @ApiOkResponse({ standardSchema: QuickGameState })
  end(@CurrentUser() user: AuthUser, @Param('id', Id) id: string, @Param('gameId', Id) gameId: string): Promise<QuickGameState> {
    return this.quick.end(id, gameId, user.userId);
  }

  @Post(':gameId/guests')
  @HttpCode(200)
  @ApiOperation({ operationId: 'setQuickGuests', summary: 'Admin: open / close the web join link for guests (PLAN §3.12)' })
  @ApiOkResponse({ standardSchema: QuickGameState })
  setGuests(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Param('gameId', Id) gameId: string,
    @Body({ schema: SetQuickGuestsRequest }) body: SetQuickGuestsRequest,
  ): Promise<QuickGameState> {
    return this.quick.setGuests(id, gameId, user.userId, body.enabled);
  }

  @Delete(':gameId/players/:userId')
  @ApiOperation({ operationId: 'removeQuickGuest', summary: 'Admin: remove a guest from the game' })
  @ApiOkResponse({ standardSchema: QuickGameState })
  removeGuest(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Param('gameId', Id) gameId: string,
    @Param('userId', Id) guestUserId: string,
  ): Promise<QuickGameState> {
    return this.quick.removeGuest(id, gameId, user.userId, guestUserId);
  }
}
