import { Module } from '@nestjs/common';
import { AppConfigModule } from '../app-config/app-config.module.js';
import { GroupAccessService } from '../groups/group-access.service.js';
import { PhotoCoreModule } from './photo-core.module.js';
import { PhotoController } from './photo.controller.js';
import { PhotoService } from './photo.service.js';

/** App routes /v1/groups/:id/photo/* (API only). Lifecycle: PhotoCoreModule; closing: PhotoWorkerModule. */
@Module({
  imports: [AppConfigModule, PhotoCoreModule],
  controllers: [PhotoController],
  providers: [PhotoService, GroupAccessService],
})
export class PhotoModule {}
