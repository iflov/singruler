import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { TrendsClient } from './TrendsClient';

const account = vi.hoisted(() => ({ id: 'viewer' }));

vi.mock('../../lib/auth', () => ({
  useAuth: () => ({ status: 'authenticated', user: { id: account.id } }),
}));

vi.mock('../../lib/api', () => ({
  apiFetch: () =>
    Promise.resolve({
      points:
        account.id === 'viewer'
          ? [
              {
                analyzerVersion: 'pyin-1',
                recordedAt: '2026-01-01',
                sessionId: 'a',
                songTitle: '봄날',
                value: 11,
              },
              {
                analyzerVersion: 'pyin-2',
                recordedAt: '2026-01-02',
                sessionId: 'b',
                songTitle: null,
                value: 22,
              },
              {
                analyzerVersion: 'pyin-2',
                recordedAt: '2026-01-03',
                sessionId: 'c',
                songTitle: '여름밤',
                value: 33,
              },
            ]
          : [],
      versions: ['pyin-1', 'pyin-2'],
    }),
}));

vi.mock('../../components/TrendChart', () => ({
  TrendChart: ({ points }: { points: Array<{ value: number; sessionId: string }> }) => (
    <ul>
      {points.map(({ sessionId, value }) => (
        <li key={sessionId}>{value}</li>
      ))}
    </ul>
  ),
}));

describe('TrendsClient', () => {
  it('shows all metric points initially and filters by title or missing title', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <TrendsClient />
      </QueryClientProvider>,
    );
    expect(await screen.findAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByRole('option', { name: '모든 곡' })).toBeInstanceOf(HTMLOptionElement);
    expect(screen.getByRole('option', { name: '음 흔들림(센트)' })).toBeVisible();

    const filter = screen.getByRole('combobox', { name: '곡' });
    const select = (label: string) => {
      const option = screen.getByRole<HTMLOptionElement>('option', { name: label });
      fireEvent.change(filter, { target: { value: option.value } });
    };
    select('봄날');
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['11']);
    select('곡 이름 없음');
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['22']);
    select('모든 곡');
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });

  it('clears the selected song when the signed-in account changes', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const page = () => (
      <QueryClientProvider client={queryClient}>
        <TrendsClient />
      </QueryClientProvider>
    );
    const { rerender } = render(page());
    const selected = await screen.findByRole<HTMLOptionElement>('option', { name: '봄날' });
    fireEvent.change(screen.getByRole('combobox', { name: '곡' }), {
      target: { value: selected.value },
    });

    account.id = 'another-viewer';
    try {
      rerender(page());
      expect(screen.queryByRole('option', { name: '봄날' })).toBeNull();
      expect(screen.getByRole<HTMLOptionElement>('option', { name: '모든 곡' }).selected).toBe(
        true,
      );
    } finally {
      account.id = 'viewer';
    }
  });
});
