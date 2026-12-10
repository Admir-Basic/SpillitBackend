import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { AnswerRequest } from '../questions/questions.schemas.js';
import { JoinQuickAsGuestRequest, QuickGuestState } from './quick.schemas.js';
import { QuickGuestService } from './quick-guest.service.js';

const Id = { schema: z.uuid() };
const Code = { schema: z.string().min(4).max(16) };

/**
 * Guests in a quick game (PLAN §3.12) — the web page `/q/<code>`. Normal app auth (the guest's anonymous account,
 * `POST /auth/anonymous` with platform WEB); access = a player row in that one game, never group membership.
 */
@ApiTags('quick-guest')
@ApiBearerAuth()
@Controller('quick-guest')
export class QuickGuestController {
  constructor(private readonly guests: QuickGuestService) {}

  @Post(':code/join')
  @HttpCode(200)
  @ApiOperation({ operationId: 'joinQuickAsGuest', summary: 'Join a quick game from the web link with a nickname (idempotent)' })
  @ApiOkResponse({ standardSchema: QuickGuestState })
  join(
    @CurrentUser() user: AuthUser,
    @Param('code', Code) code: string,
    @Body({ schema: JoinQuickAsGuestRequest }) body: JoinQuickAsGuestRequest,
  ): Promise<QuickGuestState> {
    return this.guests.join(code, user.userId, body);
  }

  @Get('games/:gameId')
  @ApiOperation({ operationId: 'getQuickGuestGame', summary: 'The game as a guest sees it (polled by the web page)' })
  @ApiOkResponse({ standardSchema: QuickGuestState })
  get(@CurrentUser() user: AuthUser, @Param('gameId', Id) gameId: string): Promise<QuickGuestState> {
    return this.guests.get(gameId, user.userId);
  }

  @Post('games/:gameId/questions/:questionId/answer')
  @HttpCode(200)
  @ApiOperation({ operationId: 'answerQuickAsGuest', summary: 'Guest votes on the current question (no coins)' })
  @ApiOkResponse({ standardSchema: QuickGuestState })
  answer(
    @CurrentUser() user: AuthUser,
    @Param('gameId', Id) gameId: string,
    @Param('questionId', Id) questionId: string,
    @Body({ schema: AnswerRequest }) body: AnswerRequest,
  ): Promise<QuickGuestState> {
    return this.guests.answer(gameId, questionId, user.userId, body);
  }
}
