import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { RedisService } from '../redis/redis.service';

export interface AnalysisJobPayload {
  objectKey: string;
  sessionId: string;
  userId: string;
}

@Injectable()
export class SessionJobsProducer {
  private readonly streamName: string;

  constructor(
    private readonly redisService: RedisService,
    configService: ConfigService,
  ) {
    this.streamName = configService.get<string>('ANALYSIS_STREAM') ?? 'analysis:jobs';
  }

  async enqueueAnalysis(job: AnalysisJobPayload): Promise<string> {
    return this.redisService.xAdd(this.streamName, {
      objectKey: job.objectKey,
      sessionId: job.sessionId,
      userId: job.userId,
    });
  }
}
