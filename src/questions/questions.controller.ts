import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import {
  AnswerRequest,
  CustomQuestionRequest,
  CustomQuestionResult,
  HistoryQuery,
  HistoryResponse,
  NudgeResult,
  Question,
  RateRequest,
  StreakSaveResult,
  TodayResponse,
} from './questions.schemas.js';
import { QuestionsService } from './questions.service.js';

const Id = { schema: z.uuid() };

@ApiTags('questions')
@ApiBearerAuth()
@Controller('groups/:id')
export class QuestionsController {
  constructor(private readonly questions: QuestionsService) {}

  @Get('today')
  @ApiOperation({ operationId: 'getGroupToday', summary: 'Question slots for the group screen (PLAN §3.6)' })
  @ApiOkResponse({ standardSchema: TodayResponse })
  today(@CurrentUser() user: AuthUser, @Param('id', Id) id: string): Promise<TodayResponse> {
    return this.questions.today(id, user.userId);
  }

  @Get('history')
  @ApiOperation({ operationId: 'getGroupHistory', summary: 'Questions by day (default: last 30 days)' })
  @ApiOkResponse({ standardSchema: HistoryResponse })
  history(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Query({ schema: HistoryQuery }) query: HistoryQuery,
  ): Promise<HistoryResponse> {
    return this.questions.history(id, user.userId, query);
  }

  @Post('questions/custom')
  @HttpCode(200)
  @ApiOperation({ operationId: 'askCustomQuestion', summary: 'Ask the group your own question for coins (PLAN §3.5)' })
  @ApiOkResponse({ standardSchema: CustomQuestionResult })
  askCustom(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Body({ schema: CustomQuestionRequest }) body: CustomQuestionRequest,
  ): Promise<CustomQuestionResult> {
    return this.questions.askCustom(id, user.userId, body);
  }

  @Post('streak-save')
  @HttpCode(200)
  @ApiOperation({ operationId: 'saveStreak', summary: 'Buy back the streak lost at the last close' })
  @ApiOkResponse({ standardSchema: StreakSaveResult })
  saveStreak(@CurrentUser() user: AuthUser, @Param('id', Id) id: string): Promise<StreakSaveResult> {
    return this.questions.saveStreak(id, user.userId);
  }

  @Get('questions/:qid')
  @ApiOperation({ operationId: 'getQuestion', summary: 'Question; results only after voting or when closed' })
  @ApiOkResponse({ standardSchema: Question })
  get(@CurrentUser() user: AuthUser, @Param('id', Id) id: string, @Param('qid', Id) qid: string): Promise<Question> {
    return this.questions.get(id, qid, user.userId);
  }

  @Post('questions/:qid/reveal')
  @HttpCode(200)
  @ApiOperation({ operationId: 'revealQuestion' })
  @ApiOkResponse({ standardSchema: Question })
  reveal(@CurrentUser() user: AuthUser, @Param('id', Id) id: string, @Param('qid', Id) qid: string): Promise<Question> {
    return this.questions.reveal(id, qid, user.userId);
  }

  @Post('questions/:qid/answer')
  @HttpCode(200)
  @ApiOperation({ operationId: 'answerQuestion' })
  @ApiOkResponse({ standardSchema: Question })
  answer(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Param('qid', Id) qid: string,
    @Body({ schema: AnswerRequest }) body: AnswerRequest,
  ): Promise<Question> {
    return this.questions.answer(id, qid, user.userId, body);
  }

  @Post('questions/:qid/answers/:answerId/like')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'likeWrittenAnswer',
    summary: 'WRITE question: give my one "best answer" vote to someone else\'s answer (moves an earlier vote)',
  })
  @ApiOkResponse({ standardSchema: Question })
  likeWrittenAnswer(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Param('qid', Id) qid: string,
    @Param('answerId', Id) answerId: string,
  ): Promise<Question> {
    return this.questions.likeWrittenAnswer(id, qid, user.userId, answerId);
  }

  @Delete('questions/:qid/answers/like')
  @ApiOperation({ operationId: 'unlikeWrittenAnswer', summary: 'WRITE question: take my "best answer" vote back' })
  @ApiOkResponse({ standardSchema: Question })
  unlikeWrittenAnswer(@CurrentUser() user: AuthUser, @Param('id', Id) id: string, @Param('qid', Id) qid: string): Promise<Question> {
    return this.questions.likeWrittenAnswer(id, qid, user.userId, null);
  }

  @Post('questions/:qid/rate')
  @HttpCode(200)
  @ApiOperation({ operationId: 'rateQuestion', summary: '👍 / 👎 (after voting or when closed)' })
  @ApiOkResponse({ standardSchema: Question })
  rate(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Param('qid', Id) qid: string,
    @Body({ schema: RateRequest }) body: RateRequest,
  ): Promise<Question> {
    return this.questions.rate(id, qid, user.userId, body);
  }

  @Post('questions/:qid/nudge')
  @HttpCode(200)
  @ApiOperation({ operationId: 'nudgeQuestion', summary: 'Push everyone who has not voted yet (once per question)' })
  @ApiOkResponse({ standardSchema: NudgeResult })
  nudge(@CurrentUser() user: AuthUser, @Param('id', Id) id: string, @Param('qid', Id) qid: string): Promise<NudgeResult> {
    return this.questions.nudge(id, qid, user.userId);
  }
}
