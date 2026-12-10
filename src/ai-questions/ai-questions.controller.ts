import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { AiQuestionsConfirmRequest, AiQuestionsConfirmResult, AiQuestionsPreview, AiQuestionsStatus } from './ai-questions.schemas.js';
import { AiQuestionsService } from './ai-questions.service.js';

const Id = { schema: z.uuid() };

@ApiTags('ai-questions')
@ApiBearerAuth()
@Controller('groups/:id/ai-questions')
export class AiQuestionsController {
  constructor(private readonly service: AiQuestionsService) {}

  @Get()
  @ApiOperation({ operationId: 'getAiQuestionsStatus', summary: 'AI questions about the group: price, free batch, weekly limit (PLAN §3.15)' })
  @ApiOkResponse({ standardSchema: AiQuestionsStatus })
  status(@CurrentUser() user: AuthUser, @Param('id', Id) id: string): Promise<AiQuestionsStatus> {
    return this.service.status(id, user.userId);
  }

  @Post('preview')
  @HttpCode(200)
  @ApiOperation({ operationId: 'previewAiQuestions', summary: 'Group admin: generate a draft batch to review — nothing is charged yet' })
  @ApiOkResponse({ standardSchema: AiQuestionsPreview })
  preview(@CurrentUser() user: AuthUser, @Param('id', Id) id: string): Promise<AiQuestionsPreview> {
    return this.service.preview(id, user.userId);
  }

  @Post('confirm')
  @HttpCode(200)
  @ApiOperation({ operationId: 'confirmAiQuestions', summary: 'Group admin: pay for the batch and queue the kept questions' })
  @ApiOkResponse({ standardSchema: AiQuestionsConfirmResult })
  confirm(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Body({ schema: AiQuestionsConfirmRequest }) body: AiQuestionsConfirmRequest,
  ): Promise<AiQuestionsConfirmResult> {
    return this.service.confirm(id, user.userId, body);
  }
}
