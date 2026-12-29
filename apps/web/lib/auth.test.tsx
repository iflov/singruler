import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

describe('AuthProvider overlapping logins', () => {
  const account = (name: string) => ({
    code: 200,
    data: {
      accessToken: `${name}-access`,
      user: { createdAt: '2026-01-01T00:00:00.000Z', email: `${name}@example.com`, id: name },
    },
    message: 'ok',
  });
  const unauthorized = { code: 401, data: null, message: 'expired' };
  let auth: ReturnType<typeof useAuth>;
  let replies: Record<string, (body: { code: number }) => void>;

  function Capture() {
    auth = useAuth();
    return <span data-testid="email">{auth.user?.email ?? auth.status}</span>;
  }

  async function reply(path: string, body: { code: number }) {
    await waitFor(() => expect(replies[path]).toBeDefined());
    await act(async () => {
      replies[path]?.(body);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  async function loginAs(name: string) {
    const done = auth.login(`${name}@example.com`, 'password-1234');
    await reply('/v1/auth/login', account(name));
    await act(() => done);
  }

  beforeEach(() => {
    process.env.NEXT_PUBLIC_API_BASE_URL = 'https://api.example.com';
    replies = {};
    vi.stubGlobal('fetch', (url: string) => {
      return new Promise<Response>((resolve) => {
        replies[new URL(url).pathname] = (body) => resolve(jsonResponse(body, body.code));
      });
    });
    renderWithQueryClient(
      <AuthProvider>
        <Capture />
      </AuthProvider>,
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearAccessToken();
    delete process.env.NEXT_PUBLIC_API_BASE_URL;
  });

  it.each([
    ['restores an earlier account', account('first')],
    ['fails', unauthorized],
  ])('keeps a login made before the silent refresh %s', async (_name, late) => {
    await loginAs('second');
    expect(screen.getByTestId('email')).toHaveTextContent('second@example.com');

    await reply('/v1/auth/refresh', late);
    expect(screen.getByTestId('email')).toHaveTextContent('second@example.com');
    expect(getAccessToken()).toBe('second-access');
  });

  // Both replies are ready at once, so the login completes after the refresh stored
  // its token but before the provider applied it.
  it.each([
    ['login first', ['/v1/auth/login', '/v1/auth/refresh']],
    ['refresh first', ['/v1/auth/refresh', '/v1/auth/login']],
  ])('keeps a login answered together with the silent refresh (%s)', async (_name, order) => {
    const done = auth.login('second@example.com', 'password-1234');
    await waitFor(() => expect(Object.keys(replies)).toHaveLength(2));
    await act(async () => {
      for (const path of order) {
        replies[path]?.(account(path === '/v1/auth/login' ? 'second' : 'first'));
      }
      await done;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByTestId('email')).toHaveTextContent('second@example.com');
    expect(getAccessToken()).toBe('second-access');
  });

  it('logs out even if the silent refresh finishes during the logout', async () => {
    const logout = auth.logout();
    await reply('/v1/auth/refresh', account('first'));
    await reply('/v1/auth/logout', { code: 200, data: { loggedOut: true }, message: 'ok' } as {
      code: number;
    });
    await act(() => logout);
    expect(screen.getByTestId('email')).toHaveTextContent('unauthenticated');
    expect(getAccessToken()).toBeNull();
  });

  it('ends the login instead of writing to the account a late refresh left in the cookie', async () => {
    await loginAs('second');
    await reply('/v1/auth/refresh', account('first'));
    replies = {};

    const write = apiFetch('/v1/sessions', { method: 'POST' }).catch(
      (error: Error) => error.message,
    );
    await reply('/v1/sessions', unauthorized);
    delete replies['/v1/sessions'];
    await reply('/v1/auth/refresh', account('first'));

    expect(replies['/v1/sessions']).toBeUndefined();
    expect(await write).toBe('expired');
    expect(screen.getByTestId('email')).toHaveTextContent('unauthenticated');
    expect(getAccessToken()).toBeNull();
  });

  it('keeps a login made before an earlier logout finished', async () => {
    await reply('/v1/auth/refresh', account('first'));
    expect(screen.getByTestId('email')).toHaveTextContent('first@example.com');
    const logout = auth.logout();
    await loginAs('second');
    await reply('/v1/auth/logout', { code: 200, data: { loggedOut: true }, message: 'ok' } as {
      code: number;
    });
    await act(() => logout);
    expect(screen.getByTestId('email')).toHaveTextContent('second@example.com');
    expect(getAccessToken()).toBe('second-access');
  });

  it('logs out even if the logout request fails', async () => {
    await reply('/v1/auth/refresh', account('first'));
    const logout = auth.logout().catch(() => undefined);
    await reply('/v1/auth/logout', { code: 500, data: null, message: 'down' } as { code: number });
    await act(() => logout);
    expect(screen.getByTestId('email')).toHaveTextContent('unauthenticated');
    expect(getAccessToken()).toBeNull();
  });
});
