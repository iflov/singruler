import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';

import { toIsoString } from '../common/utils/date.util';
import { TrendMetric } from './dto/trends-query.dto';
import { SessionMetric } from './entities/session-metric.entity';

interface TrendRawRow {
  analyzerVersion: string | null;
  recordedAt: Date;
  sessionId: string;
  value: string | number;
}

export interface TrendPointResponse {
  analyzerVersion: string | null;
  recordedAt: string;
  sessionId: string;
  value: number;
}

export interface TrendResponse {
  metric: TrendMetric;
  points: TrendPointResponse[];
  versions: string[];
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
export class TrendsService {
  constructor(
    @InjectRepository(SessionMetric)
    private readonly sessionMetrics: Repository<SessionMetric>,
  ) {}

  async getTrend(userId: string, metric: TrendMetric): Promise<TrendResponse> {
    const metricColumn = TREND_METRIC_COLUMNS[metric];
    const rows = await this.sessionMetrics
      .createQueryBuilder('metric')
      .innerJoin('metric.session', 'session')
      .select('session.id', 'sessionId')
      .addSelect('session.createdAt', 'recordedAt')
      .addSelect(metricColumn, 'value')
      .addSelect('metric.analyzerVersion', 'analyzerVersion')
      .where('session.userId = :userId', { userId })
      .andWhere(`${metricColumn} IS NOT NULL`)
      .orderBy('session.createdAt', 'ASC')
      .getRawMany<TrendRawRow>();

    const points = rows.map((row) => ({
      analyzerVersion: row.analyzerVersion,
      recordedAt: toIsoString(row.recordedAt),
      sessionId: row.sessionId,
      value: Number(row.value),
    }));

    return {
      metric,
      points,
      versions: [...new Set(points.flatMap((point) => point.analyzerVersion ?? []))],
    };
  }
}
