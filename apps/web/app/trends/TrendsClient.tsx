'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { TrendChart } from '../../components/TrendChart';
import { apiFetch } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import {
  TREND_METRIC_LABELS,
  TREND_METRICS,
  type TrendMetric,
  type TrendResponse,
} from '../../lib/types';

export function TrendsClient() {
  const [metric, setMetric] = useState<TrendMetric>('pitch_stability_cents');
  const { status, user } = useAuth();
  const { data, error, isLoading } = useQuery({
    enabled: status === 'authenticated' && user !== null,
    queryFn: () => apiFetch<TrendResponse>(`/v1/trends?metric=${encodeURIComponent(metric)}`),
    queryKey: ['trend', metric, user?.id],
  });

  return (
    <section className="card">
      <p className="muted">정의가 같은 analyzer_version 구간을 구분해서 해석하세요.</p>
      <h1>지표 추세</h1>
      <label>
        지표
        <select
          className="select"
          onChange={(event) => setMetric(event.target.value as TrendMetric)}
          value={metric}
        >
          {TREND_METRICS.map((trendMetric) => (
            <option key={trendMetric} value={trendMetric}>
              {TREND_METRIC_LABELS[trendMetric]}
            </option>
          ))}
        </select>
      </label>
      {status === 'loading' || isLoading ? (
        <div className="placeholder">추세를 불러오는 중...</div>
      ) : null}
      {status === 'unauthenticated' ? (
        <div className="placeholder">로그인이 필요합니다.</div>
      ) : null}
      {error instanceof Error ? <div className="placeholder error">{error.message}</div> : null}
      {data !== undefined ? <TrendChart points={data.points} versions={data.versions} /> : null}
    </section>
  );
}
