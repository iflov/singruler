import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { TrendChart } from './TrendChart';

describe('TrendChart', () => {
  it('renders a placeholder for empty points', () => {
    render(<TrendChart points={[]} versions={[]} />);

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
            value: 1,
          },
        ]}
        versions={['pyin-1']}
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
            value: 2,
          },
          {
            analyzerVersion: 'pyin-2',
            recordedAt: '2026-01-02T00:00:00.000Z',
            sessionId: 's2',
            value: 1,
          },
        ]}
        versions={['pyin-1', 'pyin-2']}
      />,
    );

    expect(screen.getByTestId('version-boundaries')).toBeInTheDocument();
    expect(screen.getByTestId('version-boundary')).toHaveTextContent('pyin-2');
  });
});
