'use client';

import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import type { TrendPoint } from '../lib/types';

interface TrendChartProps {
  points: TrendPoint[];
  versions: string[];
}

export function TrendChart({ points, versions }: TrendChartProps) {
  if (points.length === 0) {
    return <div className="placeholder">분석된 세션 없음</div>;
  }

  const chartData = points.map((point) => ({
    ...point,
    displayLabel: new Date(point.recordedAt).toLocaleString(),
  }));
  const boundaries = chartData.flatMap((point, index) => {
    if (index === 0 || point.analyzerVersion === chartData[index - 1]?.analyzerVersion) {
      return [];
    }

    return [{ index, point }];
  });

  return (
    <div className="chartShell">
      {versions.length > 1 ? (
        <div className="versionNotice" data-testid="version-boundaries">
          <strong>분석 버전 경계:</strong>
          {boundaries.map((boundary) => (
            <span data-testid="version-boundary" key={boundary.point.sessionId}>
              {boundary.point.analyzerVersion ?? 'unknown'} @ {boundary.point.displayLabel}
            </span>
          ))}
        </div>
      ) : null}
      <div className="chartCanvas" data-testid="trend-chart">
        {points.length === 1 ? (
          <span aria-label="single trend point" data-testid="single-point-dot" />
        ) : null}
        <ResponsiveContainer height={320} width="100%">
          <LineChart data={chartData} margin={{ bottom: 16, left: 8, right: 16, top: 16 }}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis dataKey="recordedAt" tickFormatter={(value) => new Date(value).toLocaleString()} />
            <YAxis domain={["auto", "auto"]} />
            <Tooltip
              formatter={(value) => [String(value), 'value']}
              labelFormatter={(_, payload) => payload?.[0]?.payload?.recordedAt ?? ''}
            />
            {boundaries.map((boundary) => (
              <ReferenceLine
                data-testid="chart-reference-line"
                key={boundary.point.sessionId}
                label={boundary.point.analyzerVersion ?? 'unknown'}
                stroke="#dc2626"
                strokeDasharray="4 4"
                x={boundary.point.recordedAt}
              />
            ))}
            <Line
              dataKey="value"
              dot={{ r: points.length === 1 ? 5 : 3 }}
              isAnimationActive={false}
              stroke="#2563eb"
              strokeWidth={2}
              type="monotone"
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
