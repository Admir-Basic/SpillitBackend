import { Module } from '@nestjs/common';
import {
  AdminBannedWordsController,
  AdminPackSectionsController,
  AdminPacksController,
  AdminPinnedController,
  AdminQuestionsController,
} from './admin-content.controller.js';
import { AdminSectionsService } from './admin-sections.service.js';
import { AdminPacksService } from './admin-packs.service.js';
import { AdminQuestionsService } from './admin-questions.service.js';
import { AdminPinnedService } from './admin-pinned.service.js';
import { AdminBannedWordsService } from './admin-banned-words.service.js';

/** Pack sections, packs, questions (import/export, preview, bulk), pinned questions, banned words (PLAN §10.4, §10.7). */
@Module({
  controllers: [
    AdminPackSectionsController,
    AdminPacksController,
    AdminQuestionsController,
    AdminPinnedController,
    AdminBannedWordsController,
  ],
  providers: [AdminSectionsService, AdminPacksService, AdminQuestionsService, AdminPinnedService, AdminBannedWordsService],
})
export class AdminContentModule {}
