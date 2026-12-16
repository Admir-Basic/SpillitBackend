import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { z } from 'zod';
import { Public } from '../../auth/decorators.js';
import { Admin, AdminRoles, AdminTag, CurrentAdmin, type AuthAdmin } from './admin-auth.js';
import { AdminCoreService } from './admin-core.service.js';
import {
  AdminList,
  AdminLoginRequest,
  AdminProfile,
  AdminRefreshRequest,
  AdminRevokedSessions,
  AdminSession,
  AuditLogPage,
  AuditLogQuery,
  ChangePasswordRequest,
  CreateAdminRequest,
  TotpCodeRequest,
  TotpSetup,
  UpdateAdminRequest,
} from './admin-core.schemas.js';

const Id = { schema: z.uuid() };

@AdminTag('auth')
@Controller('admin/auth')
export class AdminAuthController {
  constructor(private readonly core: AdminCoreService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminLogin', summary: 'Email + password (+ TOTP when 2FA is on)' })
  @ApiOkResponse({ standardSchema: AdminSession })
  login(@Body({ schema: AdminLoginRequest }) body: AdminLoginRequest): Promise<AdminSession> {
    return this.core.login(body);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminRefresh', summary: 'New access token; rotates the refresh token' })
  @ApiOkResponse({ standardSchema: AdminSession })
  refresh(@Body({ schema: AdminRefreshRequest }) body: AdminRefreshRequest): Promise<AdminSession> {
    return this.core.refresh(body.refreshToken);
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  @ApiOperation({ operationId: 'adminLogout', summary: 'Ends the session of this refresh token' })
  async logout(@Body({ schema: AdminRefreshRequest }) body: AdminRefreshRequest): Promise<void> {
    await this.core.logout(body.refreshToken);
  }
}

@AdminTag('me')
@Admin()
@Controller('admin/me')
export class AdminMeController {
  constructor(private readonly core: AdminCoreService) {}

  @Get()
  @ApiOperation({ operationId: 'adminMe' })
  @ApiOkResponse({ standardSchema: AdminProfile })
  me(@CurrentAdmin() admin: AuthAdmin): Promise<AdminProfile> {
    return this.core.me(admin.adminId);
  }

  @Post('totp/setup')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminTotpSetup', summary: 'New secret + otpauth:// URL (QR); confirm with /totp/enable' })
  @ApiOkResponse({ standardSchema: TotpSetup })
  totpSetup(@CurrentAdmin() admin: AuthAdmin): Promise<TotpSetup> {
    return this.core.totpSetup(admin);
  }

  @Post('totp/enable')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminTotpEnable' })
  @ApiOkResponse({ standardSchema: AdminProfile })
  totpEnable(@CurrentAdmin() admin: AuthAdmin, @Body({ schema: TotpCodeRequest }) body: TotpCodeRequest): Promise<AdminProfile> {
    return this.core.totpEnable(admin, body.code);
  }

  @Post('totp/disable')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminTotpDisable' })
  @ApiOkResponse({ standardSchema: AdminProfile })
  totpDisable(@CurrentAdmin() admin: AuthAdmin, @Body({ schema: TotpCodeRequest }) body: TotpCodeRequest): Promise<AdminProfile> {
    return this.core.totpDisable(admin, body.code);
  }

  @Post('sessions/revoke-others')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminLogoutOthers', summary: 'Signs out every other session of this admin' })
  @ApiOkResponse({ standardSchema: AdminRevokedSessions })
  logoutOthers(@CurrentAdmin() admin: AuthAdmin): Promise<AdminRevokedSessions> {
    return this.core.logoutOthers(admin);
  }

  @Post('password')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminChangePassword' })
  @ApiOkResponse({ standardSchema: AdminProfile })
  changePassword(
    @CurrentAdmin() admin: AuthAdmin,
    @Body({ schema: ChangePasswordRequest }) body: ChangePasswordRequest,
  ): Promise<AdminProfile> {
    return this.core.changePassword(admin, body);
  }
}

@AdminTag('admins')
@Admin('OWNER')
@Controller('admin')
export class AdminAccountsController {
  constructor(private readonly core: AdminCoreService) {}

  @Get('admins')
  // Read-only list for assigning support tickets to colleagues; managing accounts stays OWNER-only.
  @AdminRoles('ADMIN', 'SUPPORT')
  @ApiOperation({ operationId: 'adminListAdmins' })
  @ApiOkResponse({ standardSchema: AdminList })
  list(): Promise<AdminList> {
    return this.core.list();
  }

  @Post('admins')
  @ApiOperation({ operationId: 'adminCreateAdmin' })
  @ApiOkResponse({ standardSchema: AdminProfile })
  create(@CurrentAdmin() admin: AuthAdmin, @Body({ schema: CreateAdminRequest }) body: CreateAdminRequest): Promise<AdminProfile> {
    return this.core.create(admin, body);
  }

  @Patch('admins/:adminId')
  @ApiOperation({ operationId: 'adminUpdateAdmin' })
  @ApiOkResponse({ standardSchema: AdminProfile })
  update(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('adminId', Id) id: string,
    @Body({ schema: UpdateAdminRequest }) body: UpdateAdminRequest,
  ): Promise<AdminProfile> {
    return this.core.update(admin, id, body);
  }

  @Get('audit-logs')
  @AdminRoles('ADMIN')
  @ApiOperation({ operationId: 'adminListAuditLogs' })
  @ApiOkResponse({ standardSchema: AuditLogPage })
  auditLogs(@Query({ schema: AuditLogQuery }) query: AuditLogQuery): Promise<AuditLogPage> {
    return this.core.auditLogs(query);
  }
}
