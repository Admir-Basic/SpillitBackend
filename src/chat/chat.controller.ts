import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { OkResponse } from '../me/me.schemas.js';
import { ChatMessage, MessagePage, MessagesQuery, ReactionResult, ReactRequest, SendMessageRequest } from './chat.schemas.js';
import { ChatService } from './chat.service.js';

const Id = { schema: z.uuid() };

@ApiTags('chat')
@ApiBearerAuth()
@Controller()
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  @Get('groups/:id/questions/:qid/messages')
  @ApiOperation({ operationId: 'listMessages', summary: 'Chat under a question (after voting), newest page first' })
  @ApiOkResponse({ standardSchema: MessagePage })
  list(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Param('qid', Id) qid: string,
    @Query({ schema: MessagesQuery }) query: MessagesQuery,
  ): Promise<MessagePage> {
    return this.chat.list(id, qid, user.userId, query);
  }

  @Post('groups/:id/questions/:qid/messages')
  @ApiOperation({ operationId: 'sendMessage' })
  @ApiOkResponse({ standardSchema: ChatMessage })
  send(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Param('qid', Id) qid: string,
    @Body({ schema: SendMessageRequest }) body: SendMessageRequest,
  ): Promise<ChatMessage> {
    return this.chat.send(id, qid, user.userId, body);
  }

  @Delete('messages/:mid')
  @ApiOperation({ operationId: 'deleteMessage', summary: 'Delete my own message' })
  @ApiOkResponse({ standardSchema: OkResponse })
  async remove(@CurrentUser() user: AuthUser, @Param('mid', Id) mid: string): Promise<OkResponse> {
    await this.chat.remove(mid, user.userId);
    return { ok: true };
  }

  @Post('messages/:mid/reactions')
  @HttpCode(200)
  @ApiOperation({ operationId: 'toggleReaction', summary: 'Add or remove my emoji reaction' })
  @ApiOkResponse({ standardSchema: ReactionResult })
  react(
    @CurrentUser() user: AuthUser,
    @Param('mid', Id) mid: string,
    @Body({ schema: ReactRequest }) body: ReactRequest,
  ): Promise<ReactionResult> {
    return this.chat.react(mid, user.userId, body.emoji);
  }
}
