import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { badRequest } from '../../common/errors.js';
import { z } from 'zod';
import { OkResponse } from '../../me/me.schemas.js';
import { Admin, AdminRoles, AdminTag, CurrentAdmin, type AuthAdmin } from '../core/admin-auth.js';
import { AdminSectionsService } from './admin-sections.service.js';
import { AdminPacksService } from './admin-packs.service.js';
import { AdminQuestionsService } from './admin-questions.service.js';
import { AdminPinnedService } from './admin-pinned.service.js';
import { AdminBannedWordsService } from './admin-banned-words.service.js';
import {
  AddBannedWordsRequest,
  AddBannedWordsResult,
  AdminBannedWordList,
  AdminExportFile,
  AdminImportResult,
  AdminPackDetail,
  AdminPackPage,
  AdminPackSection,
  AdminPackSectionList,
  AdminPinnedList,
  AdminPinnedQuestion,
  AdminQuestion,
  AdminQuestionPage,
  AdminQuestionPreview,
  BannedWordsQuery,
  BulkQuestionsRequest,
  BulkQuestionsResult,
  CreatePackRequest,
  CreatePackSectionRequest,
  CreateQuestionRequest,
  DeletePackResult,
  DeleteQuestionResult,
  ExportQuestionsQuery,
  ImportQuestionsRequest,
  PackListQuery,
  PinnedQuery,
  PinQuestionRequest,
  PreviewQuestionRequest,
  QuestionListQuery,
  QuestionSearchQuery,
  AdminQuestionSearchPage,
  ReorderRequest,
  UpdatePackRequest,
  UpdatePackSectionRequest,
  UpdateQuestionRequest,
} from './admin-content.schemas.js';

const Id = { schema: z.uuid() };
const MAX_ICON_BYTES = 5 * 1024 * 1024;
const DateParam = { schema: z.iso.date() };
const OK = { ok: true } as const;

/** PLAN §10.4 — roles OWNER, ADMIN, CONTENT. Every write is audited. */
@AdminTag('content')
@Admin('ADMIN', 'CONTENT')
@Controller('admin/pack-sections')
export class AdminPackSectionsController {
  constructor(private readonly sections: AdminSectionsService) {}

  @Get()
  @ApiOperation({ operationId: 'adminListPackSections' })
  @ApiOkResponse({ standardSchema: AdminPackSectionList })
  list(): Promise<AdminPackSectionList> {
    return this.sections.list();
  }

  @Post()
  @ApiOperation({ operationId: 'adminCreatePackSection' })
  @ApiOkResponse({ standardSchema: AdminPackSection })
  create(@CurrentAdmin() admin: AuthAdmin, @Body({ schema: CreatePackSectionRequest }) body: CreatePackSectionRequest): Promise<AdminPackSection> {
    return this.sections.create(admin.adminId, body);
  }

  @Post('reorder')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminReorderPackSections', summary: 'ids in the new order (drag & drop)' })
  @ApiOkResponse({ standardSchema: AdminPackSectionList })
  reorder(@CurrentAdmin() admin: AuthAdmin, @Body({ schema: ReorderRequest }) body: ReorderRequest): Promise<AdminPackSectionList> {
    return this.sections.reorder(admin.adminId, body.ids);
  }

  @Patch(':sectionId')
  @ApiOperation({ operationId: 'adminUpdatePackSection' })
  @ApiOkResponse({ standardSchema: AdminPackSection })
  update(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('sectionId', Id) id: string,
    @Body({ schema: UpdatePackSectionRequest }) body: UpdatePackSectionRequest,
  ): Promise<AdminPackSection> {
    return this.sections.update(admin.adminId, id, body);
  }

  @Delete(':sectionId')
  @ApiOperation({ operationId: 'adminDeletePackSection', summary: 'Only an empty section (409 INVALID_STATE otherwise)' })
  @ApiOkResponse({ standardSchema: OkResponse })
  async remove(@CurrentAdmin() admin: AuthAdmin, @Param('sectionId', Id) id: string): Promise<OkResponse> {
    await this.sections.remove(admin.adminId, id);
    return OK;
  }
}

@AdminTag('content')
@Admin('ADMIN', 'CONTENT')
@Controller('admin/packs')
export class AdminPacksController {
  constructor(
    private readonly packs: AdminPacksService,
    private readonly questions: AdminQuestionsService,
  ) {}

  @Get()
  // SUPPORT may list packs (e.g. to grant one to a group); revenue stays null for non-finance roles.
  @AdminRoles('ADMIN', 'CONTENT', 'SUPPORT')
  @ApiOperation({ operationId: 'adminListPacks', summary: 'Packs table with stats (revenueUsd only for OWNER/ADMIN)' })
  @ApiOkResponse({ standardSchema: AdminPackPage })
  list(@CurrentAdmin() admin: AuthAdmin, @Query({ schema: PackListQuery }) query: PackListQuery): Promise<AdminPackPage> {
    return this.packs.list(admin, query);
  }

  @Post()
  @ApiOperation({ operationId: 'adminCreatePack', summary: 'New packs start inactive (hidden) by default' })
  @ApiOkResponse({ standardSchema: AdminPackDetail })
  create(@CurrentAdmin() admin: AuthAdmin, @Body({ schema: CreatePackRequest }) body: CreatePackRequest): Promise<AdminPackDetail> {
    return this.packs.create(admin, body);
  }

  @Post('reorder')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminReorderPacks', summary: 'ids in the new order (drag & drop)' })
  @ApiOkResponse({ standardSchema: AdminPackPage })
  reorder(@CurrentAdmin() admin: AuthAdmin, @Body({ schema: ReorderRequest }) body: ReorderRequest): Promise<AdminPackPage> {
    return this.packs.reorder(admin, body.ids);
  }

  @Get(':packId')
  @ApiOperation({ operationId: 'adminGetPack' })
  @ApiOkResponse({ standardSchema: AdminPackDetail })
  detail(@CurrentAdmin() admin: AuthAdmin, @Param('packId', Id) id: string): Promise<AdminPackDetail> {
    return this.packs.detail(admin, id);
  }

  @Patch(':packId')
  @ApiOperation({ operationId: 'adminUpdatePack', summary: 'The system pack keeps its slug, price, IAP id and active flag' })
  @ApiOkResponse({ standardSchema: AdminPackDetail })
  update(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('packId', Id) id: string,
    @Body({ schema: UpdatePackRequest }) body: UpdatePackRequest,
  ): Promise<AdminPackDetail> {
    return this.packs.update(admin, id, body);
  }

  @Post(':packId/icon')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_ICON_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ operationId: 'adminUploadPackIcon', summary: 'Pack icon image (PNG/JPEG/WebP/SVG ≤ 5 MB) → 512px webp; shown instead of the emoji' })
  @ApiOkResponse({ standardSchema: AdminPackDetail })
  uploadIcon(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('packId', Id) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<AdminPackDetail> {
    if (!file?.buffer?.length) throw badRequest('INVALID_FILE', 'Missing file');
    return this.packs.setIcon(admin, id, file.buffer);
  }

  @Delete(':packId/icon')
  @ApiOperation({ operationId: 'adminDeletePackIcon', summary: 'Remove the icon image (the emoji is shown again)' })
  @ApiOkResponse({ standardSchema: AdminPackDetail })
  removeIcon(@CurrentAdmin() admin: AuthAdmin, @Param('packId', Id) id: string): Promise<AdminPackDetail> {
    return this.packs.removeIcon(admin, id);
  }

  @Delete(':packId')
  @ApiOperation({ operationId: 'adminDeletePack', summary: 'Deletes an unused pack; a pack groups own is only deactivated' })
  @ApiOkResponse({ standardSchema: DeletePackResult })
  remove(@CurrentAdmin() admin: AuthAdmin, @Param('packId', Id) id: string): Promise<DeletePackResult> {
    return this.packs.remove(admin, id);
  }

  @Get(':packId/questions')
  @ApiOperation({ operationId: 'adminListPackQuestions' })
  @ApiOkResponse({ standardSchema: AdminQuestionPage })
  listQuestions(@Param('packId', Id) id: string, @Query({ schema: QuestionListQuery }) query: QuestionListQuery): Promise<AdminQuestionPage> {
    return this.questions.list(id, query);
  }

  @Post(':packId/questions')
  @ApiOperation({ operationId: 'adminCreateQuestion', summary: 'Validated per type (400 INVALID_CHOICE with `issues`)' })
  @ApiOkResponse({ standardSchema: AdminQuestion })
  createQuestion(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('packId', Id) id: string,
    @Body({ schema: CreateQuestionRequest }) body: CreateQuestionRequest,
  ): Promise<AdminQuestion> {
    return this.questions.create(admin.adminId, id, body);
  }

  @Post(':packId/questions/import')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminImportQuestions',
    summary: 'CSV/JSON import: dryRun reports per-row errors; otherwise inserts (duplicates by English text skipped)',
  })
  @ApiOkResponse({ standardSchema: AdminImportResult })
  importQuestions(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('packId', Id) id: string,
    @Body({ schema: ImportQuestionsRequest }) body: ImportQuestionsRequest,
  ): Promise<AdminImportResult> {
    return this.questions.import(admin.adminId, id, body);
  }

  @Get(':packId/questions/export')
  @ApiOperation({ operationId: 'adminExportQuestions', summary: 'File content as JSON { filename, content } for download' })
  @ApiOkResponse({ standardSchema: AdminExportFile })
  exportQuestions(@Param('packId', Id) id: string, @Query({ schema: ExportQuestionsQuery }) query: ExportQuestionsQuery): Promise<AdminExportFile> {
    return this.questions.export(id, query.format);
  }
}

@AdminTag('content')
@Admin('ADMIN', 'CONTENT')
@Controller('admin/questions')
export class AdminQuestionsController {
  constructor(private readonly questions: AdminQuestionsService) {}

  @Get()
  @ApiOperation({ operationId: 'adminSearchQuestions', summary: 'Search questions across all packs (text in any language, filters, sort)' })
  @ApiOkResponse({ standardSchema: AdminQuestionSearchPage })
  search(@Query({ schema: QuestionSearchQuery }) query: QuestionSearchQuery): Promise<AdminQuestionSearchPage> {
    return this.questions.search(query);
  }

  @Post('preview')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminPreviewQuestion', summary: 'Render a draft template with made-up members (per locale)' })
  @ApiOkResponse({ standardSchema: AdminQuestionPreview })
  preview(@Body({ schema: PreviewQuestionRequest }) body: PreviewQuestionRequest): AdminQuestionPreview {
    return this.questions.preview(body);
  }

  @Post('bulk')
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminBulkQuestions', summary: 'activate / deactivate / move to another pack' })
  @ApiOkResponse({ standardSchema: BulkQuestionsResult })
  bulk(@CurrentAdmin() admin: AuthAdmin, @Body({ schema: BulkQuestionsRequest }) body: BulkQuestionsRequest): Promise<BulkQuestionsResult> {
    return this.questions.bulk(admin.adminId, body);
  }

  @Get(':questionId')
  @ApiOperation({ operationId: 'adminGetQuestion' })
  @ApiOkResponse({ standardSchema: AdminQuestion })
  get(@Param('questionId', Id) id: string): Promise<AdminQuestion> {
    return this.questions.get(id);
  }

  @Patch(':questionId')
  @ApiOperation({ operationId: 'adminUpdateQuestion', summary: 'Validated per type after merging (400 INVALID_CHOICE)' })
  @ApiOkResponse({ standardSchema: AdminQuestion })
  update(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('questionId', Id) id: string,
    @Body({ schema: UpdateQuestionRequest }) body: UpdateQuestionRequest,
  ): Promise<AdminQuestion> {
    return this.questions.update(admin.adminId, id, body);
  }

  @Delete(':questionId')
  @ApiOperation({ operationId: 'adminDeleteQuestion', summary: 'Deletes an unused question; a played one is only deactivated' })
  @ApiOkResponse({ standardSchema: DeleteQuestionResult })
  remove(@CurrentAdmin() admin: AuthAdmin, @Param('questionId', Id) id: string): Promise<DeleteQuestionResult> {
    return this.questions.remove(admin.adminId, id);
  }
}

@AdminTag('content')
@Admin('ADMIN', 'CONTENT')
@Controller('admin/pinned')
export class AdminPinnedController {
  constructor(private readonly pinned: AdminPinnedService) {}

  @Get()
  @ApiOperation({ operationId: 'adminListPinned', summary: 'Pinned questions of the day between from and to' })
  @ApiOkResponse({ standardSchema: AdminPinnedList })
  list(@Query({ schema: PinnedQuery }) query: PinnedQuery): Promise<AdminPinnedList> {
    return this.pinned.list(query);
  }

  @Put(':date')
  @ApiOperation({ operationId: 'adminPinQuestion', summary: 'Pin a question for a date (replaces the one pinned there)' })
  @ApiOkResponse({ standardSchema: AdminPinnedQuestion })
  pin(
    @CurrentAdmin() admin: AuthAdmin,
    @Param('date', DateParam) date: string,
    @Body({ schema: PinQuestionRequest }) body: PinQuestionRequest,
  ): Promise<AdminPinnedQuestion> {
    return this.pinned.pin(admin.adminId, date, body.templateId);
  }

  @Delete(':date')
  @ApiOperation({ operationId: 'adminUnpinQuestion' })
  @ApiOkResponse({ standardSchema: OkResponse })
  async unpin(@CurrentAdmin() admin: AuthAdmin, @Param('date', DateParam) date: string): Promise<OkResponse> {
    await this.pinned.unpin(admin.adminId, date);
    return OK;
  }
}

@AdminTag('content')
// Banned words are part of moderation (PLAN §10.7) → SUPPORT too.
@Admin('ADMIN', 'CONTENT', 'SUPPORT')
@Controller('admin/banned-words')
export class AdminBannedWordsController {
  constructor(private readonly words: AdminBannedWordsService) {}

  @Get()
  @ApiOperation({ operationId: 'adminListBannedWords' })
  @ApiOkResponse({ standardSchema: AdminBannedWordList })
  list(@Query({ schema: BannedWordsQuery }) query: BannedWordsQuery): Promise<AdminBannedWordList> {
    return this.words.list(query);
  }

  @Post()
  @HttpCode(200)
  @ApiOperation({ operationId: 'adminAddBannedWords', summary: 'Lower-cased, duplicates skipped' })
  @ApiOkResponse({ standardSchema: AddBannedWordsResult })
  add(@CurrentAdmin() admin: AuthAdmin, @Body({ schema: AddBannedWordsRequest }) body: AddBannedWordsRequest): Promise<AddBannedWordsResult> {
    return this.words.add(admin.adminId, body);
  }

  @Delete(':wordId')
  @ApiOperation({ operationId: 'adminDeleteBannedWord' })
  @ApiOkResponse({ standardSchema: OkResponse })
  async remove(@CurrentAdmin() admin: AuthAdmin, @Param('wordId', Id) id: string): Promise<OkResponse> {
    await this.words.remove(admin.adminId, id);
    return OK;
  }
}
