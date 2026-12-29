import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { TrendMetric } from '../dto/trends-query.dto';
import { SessionMetric } from '../entities/session-metric.entity';

export interface TrendRawRow {
  analyzerVersion: string | null;
  recordedAt: Date;
  sessionId: string;
  songTitle: string | null;
  value: string | number;
}

const TREND_METRIC_COLUMNS: Record<TrendMetric, string> = {
  [TrendMetric.DurationS]: 'metric.durationS',
  [TrendMetric.DynamicRangeSt]: 'metric.dynamicRangeSt',
  [TrendMetric.F0MaxHz]: 'metric.f0MaxHz',
  [TrendMetric.F0MinHz]: 'metric.f0MinHz',
  [TrendMetric.LongestSustainS]: 'metric.longestSustainS',
  [TrendMetric.PitchStabilityCents]: 'metric.pitchStabilityCents',
  [TrendMetric.VoicedFrameCount]: 'metric.voicedFrameCount',
  [TrendMetric.VoicedRatio]: 'metric.voicedRatio',
};

@Injectable()
export class SessionMetricRepository {
  constructor(
    @InjectRepository(SessionMetric)
    private readonly sessionMetrics: Repository<SessionMetric>,
  ) {}

  findTrendRowsByUserAndMetric(userId: string, metric: TrendMetric): Promise<TrendRawRow[]> {
    const metricColumn = TREND_METRIC_COLUMNS[metric];

    return this.sessionMetrics
      .createQueryBuilder('metric')
      .innerJoin('metric.session', 'session')
      .select('session.id', 'sessionId')
      .addSelect('session.createdAt', 'recordedAt')
      .addSelect('session.songTitle', 'songTitle')
      .addSelect(metricColumn, 'value')
      .addSelect('metric.analyzerVersion', 'analyzerVersion')
      .where('session.userId = :userId', { userId })
      .andWhere(`${metricColumn} IS NOT NULL`)
      .orderBy('session.createdAt', 'ASC')
      .getRawMany<TrendRawRow>();
  }
}
