import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { z } from 'zod';
import { Admin, AdminTag, CurrentAdmin, type AuthAdmin } from '../core/admin-auth.js';
import { AdminModerationService } from './admin-moderation.service.js';
import {
  AdminReportPage,
  AdminReportsQuery,
  AdminResolveReportRequest,
  AdminResolveReportResult,
  AdminWorstQuestionList,
  AdminWorstQuestionsQuery,
} from './admin-moderation.schemas.js';

const Id = { schema: z.uuid() };

/** PLAN §10.7 — OWNER, ADMIN, SUPPORT. */
@AdminTag('moderation')
@Admin('ADMIN', 'SUPPORT')
@Controller('admin')
export class AdminModerationController {
  constructor(private readonly moderation: AdminModerationService) {}

  @Get('reports')
  @ApiOperation({ operationId: 'adminListReports', summary: 'Report queue with a resolved preview of each target' })
  @ApiOkResponse({ standardSchema: AdminReportPage })
  list(@Query({ schema: AdminReportsQuery }) query: AdminReportsQuery): Promise<AdminReportPage> {
    return this.moderation.list(query);
  }

  @Post('reports/:reportId/resolve')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminResolveReport', summary: 'Dismiss, delete the content, or ban the user' })
  @ApiOkResponse({ standardSchema: AdminResolveReportResult })
  resolve(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('reportId', Id) id: string,
    @Body({ schema: AdminResolveReportRequest }) body: AdminResolveReportRequest,
  ): Promise<AdminResolveReportResult> {
    return this.moderation.resolve(id, body, admin);
  }

  @Get('moderation/worst-questions')
  @ApiOperation({ operationId: 'adminListWorstQuestions', summary: 'Templates with the highest 👎 share (min votes)' })
  @ApiOkResponse({ standardSchema: AdminWorstQuestionList })
  worst(@Query({ schema: AdminWorstQuestionsQuery }) query: AdminWorstQuestionsQuery): Promise<AdminWorstQuestionList> {
    return this.moderation.worstQuestions(query);
  }
}
