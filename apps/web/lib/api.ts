export interface ApiEnvelope<T> {
  code: number;
  data: T | null;
  message: string;
}

export interface AuthUser {
  createdAt: string;
  email: string;
  id: string;
}

export interface AuthPayload {
  accessToken: string;
  user: AuthUser;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

let accessToken: string | null = null;
// Who the token belongs to, or null until a login or refresh names the user.
let userId: string | null = null;
// Goes up on every login and logout, but not when a token is refreshed. Work that
// started under another number belongs to an earlier login and must not touch this one.
let loginNumber = 0;
let refreshPromise: Promise<AuthPayload> | null = null;
let authInvalidationHandler: (() => void) | null = null;

export function getAccessToken(): string | null {
  return accessToken;
}

export function getLoginNumber(): number {
  return loginNumber;
}

/** Starts another login. A refresh of the current login does not go through here. */
export function setAccessToken(token: string | null, tokenUserId: string | null = null): void {
  accessToken = token;
  userId = tokenUserId;
  loginNumber += 1;
  // The new login must not wait for, or share, a refresh of the earlier one.
  refreshPromise = null;
}

export function clearAccessToken(): void {
  setAccessToken(null);
}

export function setAuthInvalidationHandler(handler: (() => void) | null): void {
  authInvalidationHandler = handler;
}

export async function unwrap<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as ApiEnvelope<T>;

  if (!response.ok || payload.code < 200 || payload.code >= 300 || payload.message !== 'ok') {
    throw new ApiError(payload.message || response.statusText, response.status, payload.code);
  }

  return payload.data as T;
}

export async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
  options: { retryOnUnauthorized?: boolean } = {},
): Promise<T> {
  const retryOnUnauthorized = options.retryOnUnauthorized ?? true;
  const startedIn = loginNumber;
  let response = await rawFetch(path, init);

  if (
    response.status === 401 &&
    retryOnUnauthorized &&
    path !== '/v1/auth/refresh' &&
    loginNumber === startedIn
  ) {
    try {
      await refreshAccessToken();
      if (loginNumber === startedIn) {
        response = await rawFetch(path, init);
      }
    } catch {
      if (loginNumber === startedIn) {
        invalidateAuth();
      }
    }
  }

  return unwrap<T>(response);
}

export async function refreshAccessToken(): Promise<AuthPayload> {
  if (refreshPromise === null) {
    const current = performRefreshAccessToken().finally(() => {
      // A later login may have started its own refresh in the meantime.
      if (refreshPromise === current) {
        refreshPromise = null;
      }
    });
    refreshPromise = current;
  }

  return refreshPromise;
}

async function performRefreshAccessToken(): Promise<AuthPayload> {
  const startedIn = loginNumber;
  const response = await rawFetch('/v1/auth/refresh', { method: 'POST' }, false);
  const payload = await unwrap<AuthPayload>(response);
  if (loginNumber !== startedIn) {
    throw new Error('The login changed while the token was being refreshed');
  }
  // The refresh cookie is shared by the whole browser, so a late reply or another tab
  // can leave another account in it. Fail, so that the caller ends this login.
  if (userId !== null && payload.user.id !== userId) {
    throw new Error('The refresh cookie belongs to another user');
  }
  accessToken = payload.accessToken;
  userId = payload.user.id;
  return payload;
}

function invalidateAuth(): void {
  clearAccessToken();
  authInvalidationHandler?.();
}

async function rawFetch(
  path: string,
  init: RequestInit = {},
  includeAuthorization = true,
): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = getAccessToken();

  if (includeAuthorization && token !== null) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  return fetch(`${getApiBaseUrl()}${path}`, {
    ...init,
    credentials: 'include',
    headers,
  });
}

function getApiBaseUrl(): string {
  const baseUrl = process.env.NEXT_PUBLIC_API_BASE_URL;

  if (baseUrl === undefined || baseUrl.trim() === '') {
    throw new Error('NEXT_PUBLIC_API_BASE_URL is required');
  }

  return baseUrl.replace(/\/$/, '');
}
