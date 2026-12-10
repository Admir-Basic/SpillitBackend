import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { DispatchService } from '../questions/dispatch.service.js';
import { RemindersService } from '../questions/reminders.service.js';
import { RecapService } from '../recaps/recap.service.js';
import { YearRecapService } from '../recaps/year-recap.service.js';
import { PredictionsService } from '../questions/predictions.service.js';
import { AwardsService } from '../awards/awards.service.js';
import { QuickStaleService } from '../quick/quick-stale.service.js';
import { PhotoChallengeService } from '../photo/photo-challenge.service.js';
import { PhotoCloseService } from '../photo/photo-close.service.js';
import { JOBS, QUESTIONS_QUEUE } from './queues.js';

@Processor(QUESTIONS_QUEUE)
export class QuestionsProcessor extends WorkerHost {
  private readonly logger = new Logger(QuestionsProcessor.name);

  constructor(
    private readonly dispatch: DispatchService,
    private readonly reminders: RemindersService,
    private readonly recaps: RecapService,
    private readonly yearRecaps: YearRecapService,
    private readonly quickStale: QuickStaleService,
    private readonly predictions: PredictionsService,
    private readonly awards: AwardsService,
    private readonly photoClose: PhotoCloseService,
    private readonly photos: PhotoChallengeService,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    switch (job.name) {
      case JOBS.dispatchDaily: {
        // PLAN §3.6, §9.3: fill today's slots for every group whose dailyTime just passed.
        const created = await this.dispatch.dispatchDue();
        if (created > 0) this.logger.log(`dispatched ${created} question(s)`);
        // PLAN §3.9: the dispatcher just closed yesterday's questions → score their predictions and pay the hits.
        const settled = await this.predictions.settleDue();
        if (settled > 0) this.logger.log(`settled predictions of ${settled} question(s)`);
        return;
      }
      case JOBS.reminders:
        await this.reminders.run();
        return;
      case JOBS.quickStale:
        await this.quickStale.expire();
        return;
      case JOBS.photoClose: {
        // PLAN §3.13: winner = most votes, coins once per challenge.
        const closed = await this.photoClose.closeDue();
        if (closed > 0) this.logger.log(`closed ${closed} photo challenge(s)`);
        return;
      }
      case JOBS.photoCleanup: {
        const deleted = await this.photos.cleanup();
        if (deleted > 0) this.logger.log(`deleted ${deleted} expired photo(s)`);
        return;
      }
      case JOBS.recaps: {
        // PLAN §3.4: recap every 30 days from recapAnchorDate (group-local), idempotent per period.
        const created = await this.recaps.runDue();
        if (created > 0) this.logger.log(`generated ${created} recap(s)`);
        // PLAN §3.16: year in review on 1 January from 10:00 group-local (no-op for the rest of the year).
        const years = await this.yearRecaps.runDue();
        if (years > 0) this.logger.log(`generated ${years} year recap(s)`);
        return;
      }
      case JOBS.weeklyAwards: {
        // PLAN §3.10: Sunday from limits.weeklyAwardsHour (group-local), idempotent per week.
        const created = await this.awards.runDue();
        if (created > 0) this.logger.log(`generated ${created} weekly award set(s)`);
        return;
      }
      default:
        this.logger.warn(`Unknown job ${job.name}`);
    }
  }
}
