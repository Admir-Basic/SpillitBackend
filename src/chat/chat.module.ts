import { Module } from '@nestjs/common';
import { QuestionsModule } from '../questions/questions.module.js';
import { GifsController } from '../gifs/gifs.controller.js';
import { GifsService } from '../gifs/gifs.service.js';
import { ChatController } from './chat.controller.js';
import { ChatService } from './chat.service.js';

@Module({
  imports: [QuestionsModule],
  controllers: [ChatController, GifsController],
  providers: [ChatService, GifsService],
})
export class ChatModule {}
