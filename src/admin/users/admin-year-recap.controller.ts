import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { z } from 'zod';
import { PrismaService } from '../../prisma/prisma.service.js';
import { conflict, notFound } from '../../common/errors.js';
import { formatDate, localDate } from '../../common/time.js';
import { YearRecapService } from '../../recaps/year-recap.service.js';
import { Admin, AdminTag, CurrentAdmin, type AuthAdmin } from '../core/admin-auth.js';
import { AuditService } from '../core/audit.service.js';
import { AdminGenerateYearRecapRequest, AdminGenerateYearRecapResult } from './admin-year-recap.schemas.js';

const Id = { schema: z.uuid() };

/**
 * Year in review on demand (PLAN §3.16), so it can be tested any time of year: any calendar year, one closed question
 * is enough (the scheduled run needs 20), recomputed in place, push sent unless `notify: false`. OWNER + ADMIN.
 */
@AdminTag('groups')
@Admin('ADMIN')
@Controller('admin/groups')
export class AdminYearRecapController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly recaps: YearRecapService,
    private readonly audit: AuditService,
  ) {}

  @Post(':groupId/year-recap')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminGenerateGroupYearRecap', summary: 'Generate the year-in-review recap of a group for a year and push it' })
  @ApiOkResponse({ standardSchema: AdminGenerateYearRecapResult })
  async generate(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('groupId', Id) groupId: string,
    @Body({ schema: AdminGenerateYearRecapRequest }) body: AdminGenerateYearRecapRequest,
  ): Promise<AdminGenerateYearRecapResult> {
    const group = await this.prisma.group.findUnique({
      where: { id: groupId },
      select: { name: true, timezone: true, deletedAt: true },
    });
    if (!group || group.deletedAt) throw notFound('Group not found');
    const year = body.year ?? localDate(group.timezone).getUTCFullYear();
    const res = await this.recaps.generate(groupId, year, { replace: true, minClosedQuestions: 1 });
    if (!res) throw conflict('INVALID_STATE', `No closed questions with votes in ${year}`);
    const result = {
      recapId: res.recap.id,
      year,
      periodStart: formatDate(res.recap.periodStart),
      periodEnd: formatDate(res.recap.periodEnd),
    };
    await this.audit.log(admin.adminId, 'group.yearRecap', 'group', groupId, result);
    const pushedTo = body.notify === false ? 0 : await this.recaps.notify(res.recap, group.name);
    return { ...result, pushedTo };
  }
}
