import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { apiFetch, clearAccessToken } from '../lib/api';
import { AuthProvider, useAuth } from '../lib/auth';
import { Navigation } from './Navigation';

function SessionsProbe() {
  const { status } = useAuth();
  const sessions = useQuery({
    enabled: status === 'authenticated',
    queryFn: () => apiFetch<string>('/v1/sessions'),
    queryKey: ['sessions'],
  });
  return status === 'authenticated' ? <p>{sessions.data}</p> : null;
}

describe('Navigation', () => {
  afterEach(() => {
    clearAccessToken();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([200, 500])(
    'clears visible and cached session data after logout returns %s',
    async (status) => {
      vi.stubEnv('NEXT_PUBLIC_API_BASE_URL', 'https://api.example.com');
      const json = (data: unknown, code = 200) =>
        Promise.resolve(
          Response.json({ code, data, message: code === 200 ? 'ok' : 'down' }, { status: code }),
        );
      const fetchMock = vi.fn((url: string) => {
        switch (new URL(url).pathname) {
          case '/v1/auth/refresh':
            return json({ accessToken: 'test-access', user: { id: 'singer' } });
          case '/v1/sessions':
            return json('내 세션 자료');
          case '/v1/auth/logout':
            return json(status === 200 ? { loggedOut: true } : null, status);
          default:
            throw new Error('Unexpected request');
        }
      });
      vi.stubGlobal('fetch', fetchMock);
      const client = new QueryClient();

      render(
        <QueryClientProvider client={client}>
          <AuthProvider>
            <Navigation />
            <SessionsProbe />
          </AuthProvider>
        </QueryClientProvider>,
      );
      expect(screen.queryByRole('button', { name: '로그아웃' })).toBeNull();
      expect(await screen.findByText('내 세션 자료')).toBeVisible();

      fireEvent.click(screen.getByRole('button', { name: '로그아웃' }));

      expect(await screen.findByRole('link', { name: '로그인' })).toBeVisible();
      expect(screen.queryByRole('button', { name: '로그아웃' })).toBeNull();
      expect(screen.queryByText('내 세션 자료')).toBeNull();
      expect(client.getQueryData(['sessions'])).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.example.com/v1/auth/logout',
        expect.objectContaining({ method: 'POST' }),
      );
    },
  );
});
