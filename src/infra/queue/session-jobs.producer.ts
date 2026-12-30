import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { RedisService } from '../redis/redis.service';

export interface AnalysisJobPayload {
  objectKey: string;
  outboxId?: string;
  sessionId: string;
  userId: string;
}

export interface FeedbackJobPayload {
  force?: boolean;
  requestId?: string;
  sessionId: string;
  userId: string;
}

export interface ReindexJobPayload {
  userId: string;
}

@Injectable()
export class SessionJobsProducer {
  private readonly analysisStreamName: string;
  private readonly feedbackStreamName: string;

  constructor(
    private readonly redisService: RedisService,
    configService: ConfigService,
  ) {
    this.analysisStreamName = configService.get<string>('ANALYSIS_STREAM') ?? 'analysis:jobs';
    this.feedbackStreamName = configService.get<string>('FEEDBACK_STREAM') ?? 'feedback:jobs';
  }

  async enqueueAnalysis(job: AnalysisJobPayload): Promise<string> {
    return this.redisService.xAdd(this.analysisStreamName, {
      objectKey: job.objectKey,
      ...(job.outboxId === undefined ? {} : { outboxId: job.outboxId }),
      sessionId: job.sessionId,
      userId: job.userId,
    });
  }

  async enqueueFeedback(job: FeedbackJobPayload): Promise<string> {
    return this.redisService.xAdd(this.feedbackStreamName, {
      force: job.force === true ? 'true' : 'false',
      ...(job.requestId === undefined ? {} : { requestId: job.requestId }),
      sessionId: job.sessionId,
      type: 'feedback',
      userId: job.userId,
    });
  }

  async enqueueReindex(job: ReindexJobPayload): Promise<string> {
    return this.redisService.xAdd(this.feedbackStreamName, {
      type: 'reindex',
      userId: job.userId,
    });
  }
}
