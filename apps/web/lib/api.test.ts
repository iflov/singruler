import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  apiFetch,
  clearAccessToken,
  getAccessToken,
  refreshAccessToken,
  setAccessToken,
  setAuthInvalidationHandler,
  unwrap,
} from './api';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
    status,
  });
}

describe('apiFetch envelope handling', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearAccessToken();
    setAuthInvalidationHandler(null);
    delete process.env.NEXT_PUBLIC_API_BASE_URL;
  });

  it('unwrap returns data for the standard success envelope', async () => {
    await expect(
      unwrap<{ ok: true }>(jsonResponse({ code: 200, data: { ok: true }, message: 'ok' })),
    ).resolves.toEqual({ ok: true });
  });

  it('unwrap throws and preserves message for failed envelopes', async () => {
    await expect(
      unwrap(jsonResponse({ code: 400, data: null, message: 'bad metric' }, 400)),
    ).rejects.toThrow('bad metric');
  });

  it('sends credentials include and bearer access token', async () => {
    process.env.NEXT_PUBLIC_API_BASE_URL = 'https://api.example.com';
    setAccessToken('access-1');
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ code: 200, data: { sessions: [] }, message: 'ok' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiFetch('/v1/sessions')).resolves.toEqual({ sessions: [] });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example.com/v1/sessions',
      expect.objectContaining({
        credentials: 'include',
        headers: expect.any(Headers),
      }),
    );
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Headers;
    expect(headers.get('Authorization')).toBe('Bearer access-1');
  });

  it('refreshes once on 401 and retries the original request', async () => {
    process.env.NEXT_PUBLIC_API_BASE_URL = 'https://api.example.com';
    setAccessToken('old-access');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ code: 401, data: null, message: 'unauthorized' }, 401))
      .mockResolvedValueOnce(
        jsonResponse({
          code: 200,
          data: {
            accessToken: 'new-access',
            user: { createdAt: '2026-01-01T00:00:00.000Z', email: 'a@example.com', id: 'u1' },
          },
          message: 'ok',
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ code: 200, data: { ok: true }, message: 'ok' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiFetch('/v1/trends?metric=pitch_stability_cents')).resolves.toEqual({
      ok: true,
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1]?.[0]).toBe('https://api.example.com/v1/auth/refresh');
    expect(getAccessToken()).toBe('new-access');
    const retriedHeaders = fetchMock.mock.calls[2]?.[1]?.headers as Headers;
    expect(retriedHeaders.get('Authorization')).toBe('Bearer new-access');
  });

  it('deduplicates concurrent refresh requests to protect rotating refresh tokens', async () => {
    process.env.NEXT_PUBLIC_API_BASE_URL = 'https://api.example.com';
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        code: 200,
        data: {
          accessToken: 'single-flight-access',
          user: { createdAt: '2026-01-01T00:00:00.000Z', email: 'a@example.com', id: 'u1' },
        },
        message: 'ok',
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(Promise.all([refreshAccessToken(), refreshAccessToken()])).resolves.toEqual([
      expect.objectContaining({ accessToken: 'single-flight-access' }),
      expect.objectContaining({ accessToken: 'single-flight-access' }),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.example.com/v1/auth/refresh');
  });

  it('notifies auth state when refresh fails during a protected request', async () => {
    process.env.NEXT_PUBLIC_API_BASE_URL = 'https://api.example.com';
    setAccessToken('expired-access');
    const onInvalidated = vi.fn();
    setAuthInvalidationHandler(onInvalidated);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ code: 401, data: null, message: 'expired' }, 401))
      .mockResolvedValueOnce(
        jsonResponse({ code: 401, data: null, message: 'refresh failed' }, 401),
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiFetch('/v1/sessions')).rejects.toThrow('expired');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onInvalidated).toHaveBeenCalledTimes(1);
    expect(getAccessToken()).toBeNull();
  });

  describe('after another login', () => {
    const unauthorized = () => jsonResponse({ code: 401, data: null, message: 'expired' }, 401);
    const refreshed = (accessToken: string) =>
      jsonResponse({ code: 200, data: { accessToken, user: { id: 'u1' } }, message: 'ok' });
    let calls: string[];
    let replies: Array<(response: Response) => void>;

    // Every request waits until the test answers it, in the order it was sent.
    beforeEach(() => {
      process.env.NEXT_PUBLIC_API_BASE_URL = 'https://api.example.com';
      calls = [];
      replies = [];
      vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
        const token = (init.headers as Headers).get('Authorization');
        calls.push(`${new URL(url).pathname} ${String(token)}`);
        return new Promise<Response>((resolve) => replies.push(resolve));
      });
      setAccessToken('first');
    });

    function loginAgain() {
      clearAccessToken();
      setAccessToken('second');
    }

    it('does not refresh or resend a request from the earlier login', async () => {
      const onInvalidated = vi.fn();
      setAuthInvalidationHandler(onInvalidated);
      const request = apiFetch('/v1/sessions', { method: 'POST' });
      loginAgain();
      replies[0]?.(unauthorized());

      await expect(request).rejects.toThrow('expired');
      expect(calls).toEqual(['/v1/sessions Bearer first']);
      expect(getAccessToken()).toBe('second');
      expect(onInvalidated).not.toHaveBeenCalled();
    });

    it.each([
      ['succeeds', () => refreshed('first-rotated')],
      ['fails', unauthorized],
    ])('keeps the new login when an earlier refresh %s', async (_name, reply) => {
      const onInvalidated = vi.fn();
      setAuthInvalidationHandler(onInvalidated);
      const request = apiFetch('/v1/sessions', { method: 'POST' });
      replies[0]?.(unauthorized());
      await vi.waitFor(() => expect(calls).toHaveLength(2));
      loginAgain();
      replies[1]?.(reply());

      await expect(request).rejects.toThrow('expired');
      expect(calls).toEqual(['/v1/sessions Bearer first', '/v1/auth/refresh null']);
      expect(getAccessToken()).toBe('second');
      expect(onInvalidated).not.toHaveBeenCalled();
    });

    it('does not share an earlier refresh with the new login', async () => {
      const earlier = refreshAccessToken();
      loginAgain();
      const current = refreshAccessToken();
      expect(calls).toHaveLength(2);

      replies[1]?.(refreshed('second-rotated'));
      await expect(current).resolves.toMatchObject({ accessToken: 'second-rotated' });
      replies[0]?.(refreshed('first-rotated'));
      await expect(earlier).rejects.toThrow();
      expect(getAccessToken()).toBe('second-rotated');
    });

    it('keeps sharing the current refresh after an earlier one ends', async () => {
      const earlier = refreshAccessToken();
      loginAgain();
      const current = refreshAccessToken();
      replies[0]?.(refreshed('first-rotated'));
      await expect(earlier).rejects.toThrow();

      const shared = refreshAccessToken();
      expect(calls).toHaveLength(2);
      replies[1]?.(refreshed('second-rotated'));
      await expect(Promise.all([current, shared])).resolves.toHaveLength(2);
    });
  });

  it.each([
    ['ends the login when a refresh returns another user', 'u2', null, 1],
    ['keeps the login when a refresh returns the same user', 'u1', 'rotated', 0],
  ])('%s', async (_name, id, token, invalidated) => {
    process.env.NEXT_PUBLIC_API_BASE_URL = 'https://api.example.com';
    const onInvalidated = vi.fn();
    setAuthInvalidationHandler(onInvalidated);
    const refreshed = (accessToken: string, userId: string) =>
      jsonResponse({ code: 200, data: { accessToken, user: { id: userId } }, message: 'ok' });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(refreshed('restored', 'u1'))
      .mockResolvedValueOnce(jsonResponse({ code: 401, data: null, message: 'expired' }, 401))
      .mockResolvedValueOnce(refreshed('rotated', id))
      .mockResolvedValueOnce(jsonResponse({ code: 200, data: 'done', message: 'ok' }));
    vi.stubGlobal('fetch', fetchMock);
    await refreshAccessToken();

    const result = await apiFetch('/v1/sessions', { method: 'POST' }).catch(
      (error: Error) => error.message,
    );
    expect(result).toBe(token === null ? 'expired' : 'done');
    expect(fetchMock).toHaveBeenCalledTimes(token === null ? 3 : 4);
    expect(getAccessToken()).toBe(token);
    expect(onInvalidated).toHaveBeenCalledTimes(invalidated);
  });

  it('resends every request that got a 401 while one refresh was running', async () => {
    process.env.NEXT_PUBLIC_API_BASE_URL = 'https://api.example.com';
    setAccessToken('old');
    const fetchMock = vi.fn((url: string, init: RequestInit) => {
      if (url.endsWith('/v1/auth/refresh')) {
        return Promise.resolve(
          jsonResponse({ code: 200, data: { accessToken: 'new', user: {} }, message: 'ok' }),
        );
      }
      const valid = (init.headers as Headers).get('Authorization') === 'Bearer new';
      return Promise.resolve(
        valid
          ? jsonResponse({ code: 200, data: 'done', message: 'ok' })
          : jsonResponse({ code: 401, data: null, message: 'expired' }, 401),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      Promise.all([apiFetch('/v1/sessions'), apiFetch('/v1/sessions/1/feedback')]),
    ).resolves.toEqual(['done', 'done']);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('fails explicitly when NEXT_PUBLIC_API_BASE_URL is missing', async () => {
    vi.stubGlobal('fetch', vi.fn());

    await expect(apiFetch('/v1/sessions')).rejects.toThrow('NEXT_PUBLIC_API_BASE_URL is required');
  });
});
