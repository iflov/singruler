import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  apiFetch,
  clearAccessToken,
  getAccessToken,
  refreshAccessToken,
  setAuthInvalidationHandler,
  setAccessToken,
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

  it('fails explicitly when NEXT_PUBLIC_API_BASE_URL is missing', async () => {
    vi.stubGlobal('fetch', vi.fn());

    await expect(apiFetch('/v1/sessions')).rejects.toThrow('NEXT_PUBLIC_API_BASE_URL is required');
  });
});
