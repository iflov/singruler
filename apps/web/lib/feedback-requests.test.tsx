import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FeedbackRequestsProvider, useFeedbackRequests } from './feedback-requests';

const auth = vi.hoisted(() => ({ userId: 'user-1' as string | null }));

vi.mock('./auth', () => ({
  useAuth: () => ({ user: auth.userId === null ? null : { id: auth.userId } }),
}));

let addRequest: () => void;

function Probe() {
  const [requests, updateRequests] = useFeedbackRequests();
  addRequest = () =>
    updateRequests((current) => ({
      ...current,
      'session-1': {
        error: null,
        id: Symbol(),
        phase: 'sending',
        previous: null,
        previousRequestId: null,
        requestedAt: 0,
      },
    }));
  return <span data-testid="sessions">{Object.keys(requests).join(',')}</span>;
}

const ui = () => (
  <FeedbackRequestsProvider>
    <Probe />
  </FeedbackRequestsProvider>
);

describe('FeedbackRequestsProvider', () => {
  beforeEach(() => {
    auth.userId = 'user-1';
  });

  it.each([null, 'user-2'])('drops the requests when the user becomes %s', (nextUserId) => {
    const view = render(ui());
    act(() => addRequest());
    expect(screen.getByTestId('sessions')).toHaveTextContent('session-1');

    auth.userId = nextUserId;
    view.rerender(ui());
    expect(screen.getByTestId('sessions')).toBeEmptyDOMElement();
  });

  it('ignores an update from before logout, even for the same user', () => {
    const view = render(ui());
    const lateReply = addRequest;
    auth.userId = null;
    view.rerender(ui());
    act(() => lateReply());
    expect(screen.getByTestId('sessions')).toBeEmptyDOMElement();

    auth.userId = 'user-1';
    view.rerender(ui());
    act(() => lateReply());
    expect(screen.getByTestId('sessions')).toBeEmptyDOMElement();

    act(() => addRequest());
    expect(screen.getByTestId('sessions')).toHaveTextContent('session-1');
  });
});
