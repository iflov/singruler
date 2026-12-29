import { Injectable } from '@nestjs/common';

import { toIsoString } from '../common/utils/date.util';
import { TrendMetric } from './dto/trends-query.dto';
import { SessionMetricRepository } from './repository/session-metric.repository';

export interface TrendPointResponse {
  analyzerVersion: string | null;
  recordedAt: string;
  sessionId: string;
  songTitle: string | null;
  value: number;
}

export interface TrendResponse {
  metric: TrendMetric;
  points: TrendPointResponse[];
  versions: string[];
}

@Injectable()
export class TrendsService {
  constructor(private readonly sessionMetrics: SessionMetricRepository) {}

  async getTrend(userId: string, metric: TrendMetric): Promise<TrendResponse> {
    const rows = await this.sessionMetrics.findTrendRowsByUserAndMetric(userId, metric);

    const points = rows.map((row) => ({
      analyzerVersion: row.analyzerVersion,
      recordedAt: toIsoString(row.recordedAt),
      sessionId: row.sessionId,
      songTitle: row.songTitle,
      value: Number(row.value),
    }));

    return {
      metric,
      points,
      versions: [...new Set(points.flatMap((point) => point.analyzerVersion ?? []))],
    };
  }
}
