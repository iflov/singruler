import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { apiFetch, clearAccessToken, getAccessToken } from './api';
import { AuthProvider, useAuth } from './auth';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
    status,
  });
}

function Probe() {
  const { status, user } = useAuth();
  return (
    <div>
      <span data-testid="status">{status}</span>
      <span data-testid="email">{user?.email ?? 'none'}</span>
    </div>
  );
}

function ExpiringProbe() {
  const { status, user } = useAuth();

  return (
    <div>
      <span data-testid="status">{status}</span>
      <span data-testid="email">{user?.email ?? 'none'}</span>
      <button onClick={() => void apiFetch('/v1/sessions').catch(() => undefined)} type="button">
        load protected data
      </button>
    </div>
  );
}

function RegisterProbe() {
  const { register, status, user } = useAuth();
  return (
    <div>
      <span data-testid="status">{status}</span>
      <span data-testid="email">{user?.email ?? 'none'}</span>
      <button onClick={() => void register('new@example.com', 'password-1234')} type="button">
        register
      </button>
    </div>
  );
}

function renderWithQueryClient(children: ReactNode) {
  const queryClient = new QueryClient();

  return {
    queryClient,
    ...render(<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>),
  };
}

describe('AuthProvider bootstrap', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearAccessToken();
    delete process.env.NEXT_PUBLIC_API_BASE_URL;
  });

  it('restores memory access token from the refresh cookie on mount', async () => {
    process.env.NEXT_PUBLIC_API_BASE_URL = 'https://api.example.com';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          code: 200,
          data: {
            accessToken: 'boot-access',
            user: {
              createdAt: '2026-01-01T00:00:00.000Z',
              email: 'singer@example.com',
              id: 'user-1',
            },
          },
          message: 'ok',
        }),
      ),
    );

    renderWithQueryClient(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('authenticated'));
    expect(screen.getByTestId('email')).toHaveTextContent('singer@example.com');
    expect(getAccessToken()).toBe('boot-access');
  });

  it('falls back to unauthenticated when silent refresh fails', async () => {
    process.env.NEXT_PUBLIC_API_BASE_URL = 'https://api.example.com';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ code: 401, data: null, message: 'missing' }, 401)),
    );

    renderWithQueryClient(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated'));
    expect(screen.getByTestId('email')).toHaveTextContent('none');
    expect(getAccessToken()).toBeNull();
  });

  it('invalidates auth state and cached owner data when mid-session refresh fails', async () => {
    process.env.NEXT_PUBLIC_API_BASE_URL = 'https://api.example.com';
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          code: 200,
          data: {
            accessToken: 'boot-access',
            user: {
              createdAt: '2026-01-01T00:00:00.000Z',
              email: 'singer@example.com',
              id: 'user-1',
            },
          },
          message: 'ok',
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ code: 401, data: null, message: 'expired' }, 401))
      .mockResolvedValueOnce(
        jsonResponse({ code: 401, data: null, message: 'refresh failed' }, 401),
      );
    vi.stubGlobal('fetch', fetchMock);

    const { queryClient } = renderWithQueryClient(
      <AuthProvider>
        <ExpiringProbe />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('authenticated'));
    queryClient.setQueryData(['sessions', 'user-1'], [{ id: 'stale-session' }]);

    screen.getByRole('button', { name: 'load protected data' }).click();

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated'));
    expect(screen.getByTestId('email')).toHaveTextContent('none');
    expect(getAccessToken()).toBeNull();
    expect(queryClient.getQueryData(['sessions', 'user-1'])).toBeUndefined();
  });

  it('registers and then logs the new user in', async () => {
    process.env.NEXT_PUBLIC_API_BASE_URL = 'https://api.example.com';
    const user = {
      createdAt: '2026-01-01T00:00:00.000Z',
      email: 'new@example.com',
      id: 'user-new',
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ code: 401, data: null, message: 'missing' }, 401))
      .mockResolvedValueOnce(jsonResponse({ code: 201, data: { user }, message: 'ok' }, 201))
      .mockResolvedValueOnce(
        jsonResponse({ code: 200, data: { accessToken: 'new-access', user }, message: 'ok' }),
      );
    vi.stubGlobal('fetch', fetchMock);

    renderWithQueryClient(
      <AuthProvider>
        <RegisterProbe />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated'));
    screen.getByRole('button', { name: 'register' }).click();

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('authenticated'));
    expect(screen.getByTestId('email')).toHaveTextContent('new@example.com');
    expect(getAccessToken()).toBe('new-access');
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      'https://api.example.com/v1/auth/refresh',
      'https://api.example.com/v1/auth/register',
      'https://api.example.com/v1/auth/login',
    ]);
  });
});
