'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';

import {
  apiFetch,
  type AuthPayload,
  type AuthUser,
  clearAccessToken,
  getLoginNumber,
  refreshAccessToken,
  setAccessToken,
  setAuthInvalidationHandler,
} from './api';

type AuthStatus = 'authenticated' | 'loading' | 'unauthenticated';

interface AuthContextValue {
  bootstrap: () => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  register: (email: string, password: string) => Promise<void>;
  status: AuthStatus;
  user: AuthUser | null;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [user, setUser] = useState<AuthUser | null>(null);

  const showLogin = useCallback(
    (nextUser: AuthUser) => {
      queryClient.clear();
      setUser(nextUser);
      setStatus('authenticated');
    },
    [queryClient],
  );

  const invalidateAuthState = useCallback(() => {
    queryClient.clear();
    clearAccessToken();
    setUser(null);
    setStatus('unauthenticated');
  }, [queryClient]);

  const bootstrap = useCallback(async () => {
    const startedIn = getLoginNumber();
    setStatus('loading');
    try {
      const payload = await refreshAccessToken();
      // The user may have logged in while the refresh was running, even after it
      // stored its token. The refresh keeps the login number, so a logout that is
      // already running still ends the restored login.
      if (getLoginNumber() === startedIn) {
        showLogin(payload.user);
      }
    } catch {
      if (getLoginNumber() === startedIn) {
        invalidateAuthState();
      }
    }
  }, [invalidateAuthState, showLogin]);

  const login = useCallback(
    async (email: string, password: string) => {
      const payload = await apiFetch<AuthPayload>(
        '/v1/auth/login',
        {
          body: JSON.stringify({ email, password }),
          headers: { 'content-type': 'application/json' },
          method: 'POST',
        },
        { retryOnUnauthorized: false },
      );
      setAccessToken(payload.accessToken, payload.user.id);
      showLogin(payload.user);
    },
    [showLogin],
  );

  const register = useCallback(
    async (email: string, password: string) => {
      await apiFetch<{ user: AuthUser }>(
        '/v1/auth/register',
        {
          body: JSON.stringify({ email, password }),
          headers: { 'content-type': 'application/json' },
          method: 'POST',
        },
        { retryOnUnauthorized: false },
      );
      await login(email, password);
    },
    [login],
  );

  const logout = useCallback(async () => {
    const startedIn = getLoginNumber();
    try {
      await apiFetch<{ loggedOut: true }>('/v1/auth/logout', { method: 'POST' });
    } finally {
      // Do not end a login that was made while this request was running.
      if (getLoginNumber() === startedIn) {
        invalidateAuthState();
      }
    }
  }, [invalidateAuthState]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    setAuthInvalidationHandler(invalidateAuthState);

    return () => setAuthInvalidationHandler(null);
  }, [invalidateAuthState]);

  const value = useMemo(
    () => ({ bootstrap, login, logout, register, status, user }),
    [bootstrap, login, logout, register, status, user],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);

  if (value === null) {
    throw new Error('useAuth must be used inside AuthProvider');
  }

  return value;
}
