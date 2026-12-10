import { Body, Controller, Get, Headers, HttpCode, Ip, Param, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Public } from '../auth/decorators.js';
import { PublicInvitePreview, PublicQuickGamePreview, PublicSupportRequest, PublicSupportResult } from './public.schemas.js';
import { PublicService } from './public.service.js';

@ApiTags('public')
@Public()
@Controller('public')
export class PublicController {
  constructor(private readonly service: PublicService) {}

  @Get('invites/:code')
  @ApiOperation({ operationId: 'getPublicInvite', summary: 'Website invite landing: group name + member count only' })
  @ApiOkResponse({ standardSchema: PublicInvitePreview })
  invite(@Param('code', { schema: z.string().min(4).max(32) }) code: string, @Ip() ip: string): Promise<PublicInvitePreview> {
    return this.service.invitePreview(code, ip);
  }

  @Get('quick/:code')
  @ApiOperation({ operationId: 'getPublicQuickGame', summary: 'Website guest join page: pack, host nickname and player count of a quick game' })
  @ApiOkResponse({ standardSchema: PublicQuickGamePreview })
  quickGame(@Param('code', { schema: z.string().min(4).max(16) }) code: string, @Ip() ip: string): Promise<PublicQuickGamePreview> {
    return this.service.quickGamePreview(code, ip);
  }

  @Post('support')
  @HttpCode(200)
  @ApiOperation({ operationId: 'createPublicSupportTicket', summary: 'Website contact / account deletion form → support inbox' })
  @ApiOkResponse({ standardSchema: PublicSupportResult })
  support(
    @Body({ schema: PublicSupportRequest }) body: PublicSupportRequest,
    @Ip() ip: string,
    @Headers('user-agent') userAgent: string | undefined,
  ): Promise<PublicSupportResult> {
    return this.service.createTicket(body, ip, userAgent);
  }
}
