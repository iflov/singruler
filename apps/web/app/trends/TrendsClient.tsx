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
  const { status, user } = useAuth();
  if (status === 'loading') {
    return <div className="placeholder">추세를 불러오는 중...</div>;
  }
  if (user === null || status !== 'authenticated') {
    return <div className="placeholder">로그인이 필요합니다.</div>;
  }
  return <UserTrends key={user.id} userId={user.id} />;
}

function UserTrends({ userId }: { userId: string }) {
  const [metric, setMetric] = useState<TrendMetric>('pitch_stability_cents');
  const [song, setSong] = useState('all');
  const { data, error, isLoading } = useQuery({
    queryFn: () => apiFetch<TrendResponse>(`/v1/trends?metric=${encodeURIComponent(metric)}`),
    queryKey: ['trend', metric, userId],
  });
  const titles = new Set(data?.points.flatMap((point) => point.songTitle ?? []));
  if (song.startsWith('title:')) {
    // Keep the selection when another metric has no values for this song.
    titles.add(song.slice('title:'.length));
  }
  const points = data?.points.filter(
    (point) =>
      song === 'all' ||
      song === (point.songTitle === null ? 'untitled' : `title:${point.songTitle}`),
  );

  return (
    <section className="card">
      <h1>지표 추세</h1>
      <div className="trendsFilters">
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
        <label>
          곡
          <select className="select" onChange={(event) => setSong(event.target.value)} value={song}>
            <option value="all">모든 곡</option>
            <option value="untitled">곡 이름 없음</option>
            {[...titles]
              .sort((left, right) => left.localeCompare(right, 'ko'))
              .map((title) => (
                <option key={title} value={`title:${title}`}>
                  {title}
                </option>
              ))}
          </select>
        </label>
      </div>
      {isLoading ? <div className="placeholder">추세를 불러오는 중...</div> : null}
      {error instanceof Error ? <div className="placeholder error">{error.message}</div> : null}
      {points !== undefined ? <TrendChart points={points} /> : null}
    </section>
  );
}
