import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { z } from 'zod';
import { OkResponse } from '../../me/me.schemas.js';
import { Admin, AdminTag, CurrentAdmin, type AuthAdmin } from '../core/admin-auth.js';
import { AdminSupportService } from './admin-support.service.js';
import {
  AdminSavedReply,
  AdminSavedReplyList,
  AdminSavedReplyRequest,
  AdminSupportMessage,
  AdminSupportReplyRequest,
  AdminSupportTicket,
  AdminSupportTicketDetail,
  AdminSupportTicketPage,
  AdminUpdateSavedReplyRequest,
  AdminUpdateTicketRequest,
  TicketInboxQuery,
} from './support.schemas.js';

const Id = { schema: z.uuid() };

@AdminTag('support')
@Admin('ADMIN', 'SUPPORT')
@Controller('admin/support')
export class AdminSupportController {
  constructor(private readonly support: AdminSupportService) {}

  @Get('tickets')
  @ApiOperation({ operationId: 'adminListTickets', summary: 'Support inbox (filters, search, unread = user messages not yet seen)' })
  @ApiOkResponse({ standardSchema: AdminSupportTicketPage })
  inbox(@Query({ schema: TicketInboxQuery }) query: TicketInboxQuery): Promise<AdminSupportTicketPage> {
    return this.support.inbox(query);
  }

  @Get('tickets/:ticketId')
  @ApiOperation({
    operationId: 'adminGetTicket',
    summary: 'Thread incl. internal notes + user side panel; marks the user messages as seen',
  })
  @ApiOkResponse({ standardSchema: AdminSupportTicketDetail })
  detail(@CurrentAdmin() admin: AuthAdmin, @Param('ticketId', Id) ticketId: string): Promise<AdminSupportTicketDetail> {
    return this.support.detail(admin, ticketId);
  }

  @Post('tickets/:ticketId/messages')
  @ApiOperation({
    operationId: 'adminReplyToTicket',
    summary: 'Reply (→ PENDING_USER, push + socket to the user) or internal note (internal: true)',
  })
  @ApiOkResponse({ standardSchema: AdminSupportMessage })
  reply(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('ticketId', Id) ticketId: string,
    @Body({ schema: AdminSupportReplyRequest }) body: AdminSupportReplyRequest,
  ): Promise<AdminSupportMessage> {
    return this.support.reply(admin, ticketId, body);
  }

  @Patch('tickets/:ticketId')
  @ApiOperation({ operationId: 'adminUpdateTicket', summary: 'Status, priority, assignment' })
  @ApiOkResponse({ standardSchema: AdminSupportTicket })
  update(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('ticketId', Id) ticketId: string,
    @Body({ schema: AdminUpdateTicketRequest }) body: AdminUpdateTicketRequest,
  ): Promise<AdminSupportTicket> {
    return this.support.update(admin, ticketId, body);
  }

  @Get('saved-replies')
  @ApiOperation({ operationId: 'adminListSavedReplies' })
  @ApiOkResponse({ standardSchema: AdminSavedReplyList })
  listSavedReplies(): Promise<AdminSavedReplyList> {
    return this.support.listSavedReplies();
  }

  @Post('saved-replies')
  @ApiOperation({ operationId: 'adminCreateSavedReply' })
  @ApiOkResponse({ standardSchema: AdminSavedReply })
  createSavedReply(
    @CurrentAdmin() admin: AuthAdmin,
    @Body({ schema: AdminSavedReplyRequest }) body: AdminSavedReplyRequest,
  ): Promise<AdminSavedReply> {
    return this.support.createSavedReply(admin, body);
  }

  @Patch('saved-replies/:replyId')
  @ApiOperation({ operationId: 'adminUpdateSavedReply' })
  @ApiOkResponse({ standardSchema: AdminSavedReply })
  updateSavedReply(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('replyId', Id) replyId: string,
    @Body({ schema: AdminUpdateSavedReplyRequest }) body: AdminUpdateSavedReplyRequest,
  ): Promise<AdminSavedReply> {
    return this.support.updateSavedReply(admin, replyId, body);
  }

  @Delete('saved-replies/:replyId')
  @ApiOperation({ operationId: 'adminDeleteSavedReply' })
  @ApiOkResponse({ standardSchema: OkResponse })
  async deleteSavedReply(@CurrentAdmin() admin: AuthAdmin, @Param('replyId', Id) replyId: string): Promise<OkResponse> {
    await this.support.deleteSavedReply(admin, replyId);
    return { ok: true };
  }
}
