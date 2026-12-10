import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { OkResponse } from '../me/me.schemas.js';
import { AnonymousAuthRequest, AuthSession, RefreshRequest } from './auth.schemas.js';
import { AuthService } from './auth.service.js';
import { Public } from './decorators.js';

@ApiTags('auth')
@Public()
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('anonymous')
  @HttpCode(200)
  @ApiOperation({ operationId: 'authAnonymous', summary: 'Create or restore an anonymous account for this install' })
  @ApiOkResponse({ standardSchema: AuthSession })
  anonymous(@Body({ schema: AnonymousAuthRequest }) body: AnonymousAuthRequest): Promise<AuthSession> {
    return this.auth.anonymous(body);
  }

  @Post('refresh')
  @HttpCode(200)
  @ApiOperation({ operationId: 'authRefresh', summary: 'Rotate the refresh token' })
  @ApiOkResponse({ standardSchema: AuthSession })
  refresh(@Body({ schema: RefreshRequest }) body: RefreshRequest): Promise<AuthSession> {
    return this.auth.refresh(body.refreshToken);
  }

  @Post('logout')
  @HttpCode(200)
  @ApiOperation({ operationId: 'authLogout' })
  @ApiOkResponse({ standardSchema: OkResponse })
  async logout(@Body({ schema: RefreshRequest }) body: RefreshRequest): Promise<OkResponse> {
    await this.auth.logout(body.refreshToken);
    return { ok: true };
  }
}
