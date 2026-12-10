import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentUser, type AuthUser } from '../../auth/decorators.js';
import { OkResponse } from '../../me/me.schemas.js';
import { SupportService } from './support.service.js';
import {
  SupportCreateTicketRequest,
  SupportMessage,
  SupportReplyRequest,
  SupportTicketDetail,
  SupportTicketList,
} from './support.schemas.js';

const Id = { schema: z.uuid() };

/** App users' support tickets (Settings → Support → My tickets, PLAN §4.11). */
@ApiTags('support')
@ApiBearerAuth()
@Controller('support/tickets')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Get()
  @ApiOperation({ operationId: 'listMyTickets', summary: 'My tickets, newest activity first, with unread support replies' })
  @ApiOkResponse({ standardSchema: SupportTicketList })
  list(@CurrentUser() user: AuthUser): Promise<SupportTicketList> {
    return this.support.list(user.userId);
  }

  @Post()
  @HttpCode(200)
  @ApiOperation({ operationId: 'createTicket', summary: 'Open a ticket (app version + platform come from the current device)' })
  @ApiOkResponse({ standardSchema: SupportTicketDetail })
  create(
    @CurrentUser() user: AuthUser,
    @Body({ schema: SupportCreateTicketRequest }) body: SupportCreateTicketRequest,
  ): Promise<SupportTicketDetail> {
    return this.support.create(user, body);
  }

  @Get(':ticketId')
  @ApiOperation({ operationId: 'getMyTicket', summary: 'Ticket thread (oldest message first)' })
  @ApiOkResponse({ standardSchema: SupportTicketDetail })
  get(@CurrentUser() user: AuthUser, @Param('ticketId', Id) ticketId: string): Promise<SupportTicketDetail> {
    return this.support.detail(user.userId, ticketId);
  }

  @Post(':ticketId/messages')
  @HttpCode(200)
  @ApiOperation({ operationId: 'replyToTicket', summary: 'Reply; reopens a resolved ticket (closed → 409 INVALID_STATE)' })
  @ApiOkResponse({ standardSchema: SupportMessage })
  reply(
    @CurrentUser() user: AuthUser,
    @Param('ticketId', Id) ticketId: string,
    @Body({ schema: SupportReplyRequest }) body: SupportReplyRequest,
  ): Promise<SupportMessage> {
    return this.support.reply(user.userId, ticketId, body.text);
  }

  @Post(':ticketId/read')
  @HttpCode(200)
  @ApiOperation({ operationId: 'markTicketRead', summary: 'Mark support replies as read (clears the badge)' })
  @ApiOkResponse({ standardSchema: OkResponse })
  async read(@CurrentUser() user: AuthUser, @Param('ticketId', Id) ticketId: string): Promise<OkResponse> {
    await this.support.markRead(user.userId, ticketId);
    return { ok: true };
  }
}
