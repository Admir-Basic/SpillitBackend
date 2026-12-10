import { Body, Controller, Delete, Get, HttpCode, Patch, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { badRequest } from '../common/errors.js';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { Me, OkResponse, RegisterDeviceRequest, UpdateMeRequest } from './me.schemas.js';
import { MeService } from './me.service.js';

const MAX_AVATAR_BYTES = 8 * 1024 * 1024;

@ApiTags('me')
@ApiBearerAuth()
@Controller('me')
export class MeController {
  constructor(private readonly me: MeService) {}

  @Get()
  @ApiOperation({ operationId: 'getMe' })
  @ApiOkResponse({ standardSchema: Me })
  get(@CurrentUser() user: AuthUser): Promise<Me> {
    return this.me.get(user.userId);
  }

  @Patch()
  @ApiOperation({ operationId: 'updateMe' })
  @ApiOkResponse({ standardSchema: Me })
  update(@CurrentUser() user: AuthUser, @Body({ schema: UpdateMeRequest }) body: UpdateMeRequest): Promise<Me> {
    return this.me.update(user.userId, body);
  }

  @Delete()
  @ApiOperation({
    operationId: 'deleteMe',
    summary: 'Delete my account now: anonymised, removed from all groups, signed out everywhere (irreversible)',
  })
  @ApiOkResponse({ standardSchema: OkResponse })
  async deleteAccount(@CurrentUser() user: AuthUser): Promise<OkResponse> {
    await this.me.deleteAccount(user.userId);
    return { ok: true };
  }

  @Post('avatar')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_AVATAR_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } },
  })
  @ApiOperation({ operationId: 'uploadMyAvatar', summary: 'Profile picture (cropped to a 512px square webp)' })
  @ApiOkResponse({ standardSchema: Me })
  uploadAvatar(@CurrentUser() user: AuthUser, @UploadedFile() file: Express.Multer.File | undefined): Promise<Me> {
    if (!file?.buffer?.length) throw badRequest('INVALID_FILE', 'Missing file');
    return this.me.setAvatar(user.userId, file.buffer);
  }

  @Delete('avatar')
  @ApiOperation({ operationId: 'deleteMyAvatar' })
  @ApiOkResponse({ standardSchema: Me })
  deleteAvatar(@CurrentUser() user: AuthUser): Promise<Me> {
    return this.me.removeAvatar(user.userId);
  }

  @Post('devices')
  @HttpCode(200)
  @ApiOperation({ operationId: 'registerDevice', summary: 'Save the push token of the current device' })
  @ApiOkResponse({ standardSchema: OkResponse })
  async registerDevice(
    @CurrentUser() user: AuthUser,
    @Body({ schema: RegisterDeviceRequest }) body: RegisterDeviceRequest,
  ): Promise<OkResponse> {
    await this.me.registerDevice(user, body);
    return { ok: true };
  }
}
