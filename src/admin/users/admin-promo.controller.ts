import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { z } from 'zod';
import { Admin, AdminTag, CurrentAdmin, type AuthAdmin } from '../core/admin-auth.js';
import { AdminPromoService } from './admin-promo.service.js';
import {
  AdminCreatePromoCodeRequest,
  AdminPromoCode,
  AdminPromoCodePage,
  AdminPromoCodesQuery,
  AdminPromoRedemptionPage,
  AdminPromoRedemptionsQuery,
  AdminUpdatePromoCodeRequest,
} from './admin-promo.schemas.js';
import { AdminOk } from './admin-users.schemas.js';

const Id = { schema: z.uuid() };

/** PLAN §10.8 — OWNER, ADMIN. */
@AdminTag('promo-codes')
@Admin('ADMIN')
@Controller('admin/promo-codes')
export class AdminPromoController {
  constructor(private readonly promo: AdminPromoService) {}

  @Get()
  @ApiOperation({ operationId: 'adminListPromoCodes' })
  @ApiOkResponse({ standardSchema: AdminPromoCodePage })
  list(@Query({ schema: AdminPromoCodesQuery }) query: AdminPromoCodesQuery): Promise<AdminPromoCodePage> {
    return this.promo.list(query);
  }

  @Post()
  @ApiOperation({ operationId: 'adminCreatePromoCode' })
  @ApiOkResponse({ standardSchema: AdminPromoCode })
  create(
    @CurrentAdmin() admin: AuthAdmin,
    @Body({ schema: AdminCreatePromoCodeRequest }) body: AdminCreatePromoCodeRequest,
  ): Promise<AdminPromoCode> {
    return this.promo.create(body, admin);
  }

  @Get(':promoId')
  @ApiOperation({ operationId: 'adminGetPromoCode' })
  @ApiOkResponse({ standardSchema: AdminPromoCode })
  get(@Param('promoId', Id) id: string): Promise<AdminPromoCode> {
    return this.promo.get(id);
  }

  @Patch(':promoId')
  @ApiOperation({ operationId: 'adminUpdatePromoCode', summary: 'maxUses, expiresAt, active (expire now / clear expiry)' })
  @ApiOkResponse({ standardSchema: AdminPromoCode })
  update(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('promoId', Id) id: string,
    @Body({ schema: AdminUpdatePromoCodeRequest }) body: AdminUpdatePromoCodeRequest,
  ): Promise<AdminPromoCode> {
    return this.promo.update(id, body, admin);
  }

  @Delete(':promoId')
  @ApiOperation({ operationId: 'adminDeletePromoCode', summary: 'Only codes nobody redeemed' })
  @ApiOkResponse({ standardSchema: AdminOk })
  remove(@CurrentAdmin() admin: AuthAdmin, @Param('promoId', Id) id: string): Promise<AdminOk> {
    return this.promo.remove(id, admin);
  }

  @Get(':promoId/redemptions')
  @ApiOperation({ operationId: 'adminListPromoRedemptions' })
  @ApiOkResponse({ standardSchema: AdminPromoRedemptionPage })
  redemptions(
    @Param('promoId', Id) id: string,
    @Query({ schema: AdminPromoRedemptionsQuery }) query: AdminPromoRedemptionsQuery,
  ): Promise<AdminPromoRedemptionPage> {
    return this.promo.redemptions(id, query);
  }
}
