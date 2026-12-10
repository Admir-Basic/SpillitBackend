import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { OkResponse } from '../me/me.schemas.js';
import { CreateReportRequest, ReportsService } from './reports.service.js';

@ApiTags('reports')
@ApiBearerAuth()
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Post()
  @HttpCode(200)
  @ApiOperation({ operationId: 'createReport', summary: 'Report a member, message, question, group or photo challenge photo' })
  @ApiOkResponse({ standardSchema: OkResponse })
  async create(@CurrentUser() user: AuthUser, @Body({ schema: CreateReportRequest }) body: CreateReportRequest): Promise<OkResponse> {
    await this.reports.create(user.userId, body);
    return { ok: true };
  }
}
