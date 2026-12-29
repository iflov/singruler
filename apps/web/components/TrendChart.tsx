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
}

export function TrendChart({ points }: TrendChartProps) {
  if (points.length === 0) {
    return <div className="placeholder">분석된 세션 없음</div>;
  }

  const chartData = points.map((point) => ({
    ...point,
    displayLabel: new Date(point.recordedAt).toLocaleString(),
  }));
  const boundaries = chartData.filter(
    (point, index) => index > 0 && point.analyzerVersion !== chartData[index - 1]?.analyzerVersion,
  );

  return (
    <div className="chartShell">
      {boundaries.length > 0 ? (
        <div className="versionNotice" data-testid="version-boundaries">
          <strong>분석 기준이 바뀐 시점</strong>
          {boundaries.map((point) => (
            <span data-testid="version-boundary" key={point.sessionId}>
              {point.displayLabel}
            </span>
          ))}
          <span>변경 전후의 값은 나누어 비교하세요.</span>
        </div>
      ) : null}
      <div className="chartCanvas" data-testid="trend-chart">
        {points.length === 1 ? (
          <span aria-label="분석 결과 한 건" data-testid="single-point-dot" />
        ) : null}
        <ResponsiveContainer height={320} width="100%">
          <LineChart data={chartData} margin={{ bottom: 16, left: 8, right: 16, top: 16 }}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis
              dataKey="recordedAt"
              tickFormatter={(value) => new Date(value).toLocaleString()}
            />
            <YAxis domain={['auto', 'auto']} />
            <Tooltip
              formatter={(value) => [String(value), '측정값']}
              labelFormatter={(label) => new Date(String(label)).toLocaleString()}
            />
            {boundaries.map((point) => (
              <ReferenceLine
                data-testid="chart-reference-line"
                key={point.sessionId}
                label="기준 변경"
                stroke="#dc2626"
                strokeDasharray="4 4"
                x={point.recordedAt}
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
