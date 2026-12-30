import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { SessionJobsProducer } from '../infra/queue/session-jobs.producer';
import { Session } from '../sessions/entities/session.entity';
import { Feedback } from './entities/feedback.entity';
import { FeedbackCitation } from './entities/feedback-citation.entity';
import { FeedbackRequest } from './entities/feedback-request.entity';
import { KbChunk } from './entities/kb-chunk.entity';
import { KbDocument } from './entities/kb-document.entity';
import { KbController, SessionFeedbackController } from './feedback.controller';
import { FeedbackService } from './feedback.service';

@Module({
  controllers: [SessionFeedbackController, KbController],
  imports: [
    TypeOrmModule.forFeature([
      Session,
      Feedback,
      FeedbackCitation,
      FeedbackRequest,
      KbChunk,
      KbDocument,
    ]),
  ],
  providers: [FeedbackService, SessionJobsProducer],
})
export class FeedbackModule {}
