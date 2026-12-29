'use client';

import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from 'react';

import { useAuth } from './auth';
import type { FeedbackResponse } from './types';

export interface FeedbackRequest {
  error: string | null;
  // One per click, so a late reply to an earlier click can be told apart.
  id: symbol;
  phase: 'sending' | 'waiting' | 'slow' | 'stopped' | 'failed';
  // What the page showed when the user asked. It stays on screen until a
  // feedback with another id arrives.
  previous: FeedbackResponse | null;
  requestedAt: number;
}

// Keyed by session id, so requests for different sessions do not affect each other.
type FeedbackRequests = Record<string, FeedbackRequest>;
type UpdateFeedbackRequests = (update: (current: FeedbackRequests) => FeedbackRequests) => void;

const FeedbackRequestsContext = createContext<
  readonly [FeedbackRequests, UpdateFeedbackRequests] | null
>(null);

/** Keeps pending requests while the user visits other pages. A reload loses them. */
export function FeedbackRequestsProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [state, setState] = useState({ login: 0, requests: {} as FeedbackRequests, userId });

  // Reset during render, so the next user never sees a frame of the old requests.
  if (state.userId !== userId) {
    setState({ login: state.login + 1, requests: {}, userId });
  }

  const { login, requests } = state;
  // Bound to one login: a reply that arrives after logout must not come back,
  // even when the same user logs in again.
  const updateRequests = useCallback<UpdateFeedbackRequests>(
    (update) =>
      setState((current) =>
        current.login === login ? { ...current, requests: update(current.requests) } : current,
      ),
    [login],
  );
  const value = useMemo(() => [requests, updateRequests] as const, [requests, updateRequests]);

  return (
    <FeedbackRequestsContext.Provider value={value}>{children}</FeedbackRequestsContext.Provider>
  );
}

export function useFeedbackRequests(): readonly [FeedbackRequests, UpdateFeedbackRequests] {
  const value = useContext(FeedbackRequestsContext);

  if (value === null) {
    throw new Error('useFeedbackRequests must be used inside FeedbackRequestsProvider');
  }

  return value;
}
