import { Body, Controller, Delete, Get, HttpCode, Param, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { badRequest } from '../common/errors.js';
import { GroupAccessService } from '../groups/group-access.service.js';
import { PHOTO_MAX_BYTES } from './photo.logic.js';
import { PhotoChallenge, PhotoOverview, PhotoVoteRequest } from './photo.schemas.js';
import { PhotoService } from './photo.service.js';

const Id = { schema: z.uuid() };

/** Weekly photo challenge of a group (PLAN §3.13) — members only, feature flag `features.photoChallenge`. */
@ApiTags('photo')
@ApiBearerAuth()
@Controller('groups/:id/photo')
export class PhotoController {
  constructor(
    private readonly photo: PhotoService,
    private readonly access: GroupAccessService,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'getPhotoOverview',
    summary: 'Current photo challenge (open, or closed in the last 3 days) + the last closed ones',
  })
  @ApiOkResponse({ standardSchema: PhotoOverview })
  async overview(@CurrentUser() user: AuthUser, @Param('id', Id) id: string): Promise<PhotoOverview> {
    const { group } = await this.access.requireMember(id, user.userId);
    await this.photo.assertEnabled();
    return this.photo.overview(group, user.userId);
  }

  @Get(':challengeId')
  @ApiOperation({
    operationId: 'getPhotoChallenge',
    summary: 'One challenge; photos only after sending your own or once closed, vote counts after voting or once closed',
  })
  @ApiOkResponse({ standardSchema: PhotoChallenge })
  async detail(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Param('challengeId', Id) challengeId: string,
  ): Promise<PhotoChallenge> {
    const { group } = await this.access.requireMember(id, user.userId);
    await this.photo.assertEnabled();
    return this.photo.detail(group, challengeId, user.userId);
  }

  @Post(':challengeId/submission')
  @HttpCode(200)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: PHOTO_MAX_BYTES, files: 1 },
      fileFilter: (_req, file, cb) =>
        file.mimetype.startsWith('image/') ? cb(null, true) : cb(badRequest('INVALID_FILE', 'Only images are accepted'), false),
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } },
  })
  @ApiOperation({
    operationId: 'submitPhoto',
    summary: 'Send my photo (≤ 10 MB; resized to 1600px webp, metadata removed). Sending again while open replaces it',
  })
  @ApiOkResponse({ standardSchema: PhotoChallenge })
  async submit(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Param('challengeId', Id) challengeId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<PhotoChallenge> {
    const { group } = await this.access.requireMember(id, user.userId);
    await this.photo.assertEnabled();
    if (!file?.buffer?.length) throw badRequest('INVALID_FILE', 'Missing file');
    return this.photo.submit(group, challengeId, user.userId, file.buffer);
  }

  @Delete(':challengeId/submission')
  @ApiOperation({ operationId: 'deleteMyPhoto', summary: 'Take my photo back while the challenge is open' })
  @ApiOkResponse({ standardSchema: PhotoChallenge })
  async removeMine(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Param('challengeId', Id) challengeId: string,
  ): Promise<PhotoChallenge> {
    const { group } = await this.access.requireMember(id, user.userId);
    await this.photo.assertEnabled();
    return this.photo.removeMine(group, challengeId, user.userId);
  }

  @Post(':challengeId/vote')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'votePhoto',
    summary: "Vote for somebody else's photo (only after sending your own; one vote, changeable while open)",
  })
  @ApiOkResponse({ standardSchema: PhotoChallenge })
  async vote(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Param('challengeId', Id) challengeId: string,
    @Body({ schema: PhotoVoteRequest }) body: PhotoVoteRequest,
  ): Promise<PhotoChallenge> {
    const { group } = await this.access.requireMember(id, user.userId);
    await this.photo.assertEnabled();
    return this.photo.vote(group, challengeId, user.userId, body.submissionId);
  }
}
