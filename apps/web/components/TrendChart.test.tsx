import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { TrendChart } from './TrendChart';

describe('TrendChart', () => {
  it('renders a placeholder for empty points', () => {
    render(<TrendChart points={[]} />);

    expect(screen.getByText('분석된 세션 없음')).toBeInTheDocument();
  });

  it('renders an explicit dot marker for a single point', () => {
    render(
      <TrendChart
        points={[
          {
            analyzerVersion: 'pyin-1',
            recordedAt: '2026-01-01T00:00:00.000Z',
            sessionId: 's1',
            songTitle: null,
            value: 1,
          },
        ]}
      />,
    );

    expect(screen.getByTestId('single-point-dot')).toBeInTheDocument();
  });

  it('renders version boundaries when analyzer versions are mixed', () => {
    render(
      <TrendChart
        points={[
          {
            analyzerVersion: 'pyin-1',
            recordedAt: '2026-01-01T00:00:00.000Z',
            sessionId: 's1',
            songTitle: null,
            value: 2,
          },
          {
            analyzerVersion: 'pyin-2',
            recordedAt: '2026-01-02T00:00:00.000Z',
            sessionId: 's2',
            songTitle: '봄날',
            value: 1,
          },
        ]}
      />,
    );

    expect(screen.getByTestId('version-boundaries')).toBeInTheDocument();
    expect(screen.getByText('분석 기준이 바뀐 시점')).toBeVisible();
    expect(screen.getByTestId('version-boundary')).toHaveTextContent(
      new Date('2026-01-02T00:00:00.000Z').toLocaleString(),
    );
    expect(screen.queryByText(/pyin-/)).toBeNull();
  });
});
