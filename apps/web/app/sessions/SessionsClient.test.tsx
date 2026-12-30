import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FeedbackRequestsProvider } from '../../lib/feedback-requests';
import type * as SessionFlows from '../../lib/sessions';
import type { FeedbackResponse, SessionResponse } from '../../lib/types';
import { SessionsClient } from './SessionsClient';

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  enqueueFeedback: vi.fn(),
  getFeedback: vi.fn(),
  getFeedbackRequest: vi.fn(),
  replace: vi.fn(),
  selectedId: 'session-1',
  signedIn: true,
  uploadAudioFile: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mocks.replace }),
  useSearchParams: () => new URLSearchParams({ id: mocks.selectedId }),
}));

vi.mock('../../lib/auth', () => ({
  useAuth: () =>
    mocks.signedIn
      ? {
          status: 'authenticated',
          user: { createdAt: '2026-01-01T00:00:00.000Z', email: 'user@example.com', id: 'user-1' },
        }
      : { status: 'unauthenticated', user: null },
}));

vi.mock('../../lib/api', () => ({ apiFetch: mocks.apiFetch }));

vi.mock('../../lib/sessions', async (importOriginal) => {
  const original = await importOriginal<typeof SessionFlows>();
  return {
    ...original,
    enqueueFeedback: mocks.enqueueFeedback,
    getFeedback: mocks.getFeedback,
    getFeedbackRequest: mocks.getFeedbackRequest,
    uploadAudioFile: mocks.uploadAudioFile,
  };
});

const analyzedSession: SessionResponse = {
  contentType: 'audio/wav',
  createdAt: '2026-01-01T00:00:00.000Z',
  failureReason: null,
  id: 'session-1',
  memo: null,
  metric: {
    analyzerVersion: 'pyin-1',
    createdAt: '2026-01-01T00:01:00.000Z',
    durationS: 30,
    dynamicRangeSt: 3.2,
    f0MaxHz: 440,
    f0MinHz: 220,
    id: 'metric-1',
    longestSustainS: 4.5,
    pitchStabilityCents: 12,
    voicedFrameCount: 240,
    voicedRatio: 0.8,
  },
  objectKey: 'users/user-1/sessions/session-1/recording.wav',
  originalFilename: 'demo.wav',
  songTitle: null,
  status: 'analyzed',
  updatedAt: '2026-01-01T00:01:00.000Z',
  weaknessFlags: [
    {
      createdAt: '2026-01-01T00:01:00.000Z',
      evidence: {
        analyzer_version: 'pyin-1',
        comparator: '<',
        metric: 'dynamic_range_st',
        observed: 3.2,
        threshold: 4,
      },
      id: 'flag-1',
      severity: 'warning',
      tag: 'narrow_range',
    },
  ],
};

const feedback: FeedbackResponse = {
  body: '호흡 압력을 먼저 안정화하세요.',
  citations: [
    {
      chunkId: 'chunk-1',
      docTitle: 'Breath',
      snippet: '조용한 어택으로 시작하세요.',
      sourcePath: 'breath.md',
    },
  ],
  createdAt: '2026-01-01T00:02:00.000Z',
  flagsHash: 'hash',
  id: 'feedback-1',
  model: 'gemini-2.5-flash',
  sessionId: 'session-1',
  status: 'grounded',
};

function requestStatus(
  status: 'queued' | 'retrying' | 'succeeded' | 'failed',
  failureReason: string | null = null,
  id = 'request-1',
) {
  const now = new Date().toISOString();
  return { createdAt: now, failureReason, id, status, updatedAt: now };
}

const serverRequests = new Map<string, ReturnType<typeof requestStatus>>();

function acceptRequest(sessionId = 'session-1', id = 'request-1') {
  serverRequests.set(sessionId, requestStatus('queued', null, id));
  return { entryId: 'entry-1', requestId: id, status: 'queued' };
}

function finishRequest() {
  serverRequests.set('session-1', requestStatus('succeeded'));
}

describe('SessionsClient', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    mocks.selectedId = 'session-1';
    mocks.signedIn = true;
    mocks.apiFetch.mockReset().mockResolvedValue({ items: [analyzedSession], nextCursor: null });
    mocks.getFeedback.mockReset().mockResolvedValue(feedback);
    serverRequests.clear();
    mocks.getFeedbackRequest
      .mockReset()
      .mockImplementation((id: string) => Promise.resolve(serverRequests.get(id) ?? null));
    mocks.enqueueFeedback
      .mockReset()
      .mockImplementation((id: string) => Promise.resolve(acceptRequest(id)));
    mocks.uploadAudioFile.mockReset();
  });

  it.each(['queued', 'retrying', 'failed'] as const)(
    'restores a server-side %s request in a fresh page',
    async (status) => {
      mocks.getFeedbackRequest.mockResolvedValue(
        requestStatus(status, status === 'failed' ? 'model_not_found' : null),
      );
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <FeedbackRequestsProvider>
            <SessionsClient />
          </FeedbackRequestsProvider>
        </QueryClientProvider>,
      );

      expect(await screen.findByText(feedback.body)).toBeVisible();
      if (status === 'failed') {
        expect(await screen.findByText(/모델을 찾을 수 없습니다/)).toBeVisible();
        expect(screen.getByRole('button', { name: '다시 시도' })).toBeEnabled();
      } else {
        expect(
          await screen.findByRole('button', {
            name: status === 'retrying' ? '피드백 다시 시도 중...' : '피드백 생성 중...',
          }),
        ).toBeDisabled();
      }
    },
  );

  it.each(['queued', 'retrying'] as const)(
    'allows another request after 20 minutes without a %s update',
    async (status) => {
      const now = Date.now();
      const boundary = new Date(now - 20 * 60_000).toISOString();
      const fresh = new Date(now - 60_000).toISOString();
      mocks.getFeedbackRequest.mockResolvedValue({
        ...requestStatus(status),
        createdAt: status === 'queued' ? boundary : '2026-01-01T00:00:00.000Z',
        updatedAt: status === 'queued' ? fresh : boundary,
      });
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <FeedbackRequestsProvider>
            <SessionsClient />
          </FeedbackRequestsProvider>
        </QueryClientProvider>,
      );

      expect(await screen.findByText(/응답이 없습니다/)).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
      await waitFor(() => expect(mocks.enqueueFeedback).toHaveBeenCalledWith('session-1', true));
    },
  );

  it('renders full metrics, weakness evidence, feedback, and citations', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <FeedbackRequestsProvider>
          <SessionsClient />
        </FeedbackRequestsProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByText('호흡 압력을 먼저 안정화하세요.')).toBeVisible());
    expect(screen.getAllByText('demo.wav')).toHaveLength(2);
    expect(screen.getByText('가장 낮은 음(Hz)')).toBeVisible();
    expect(screen.getByText(/220/)).toBeVisible();
    expect(screen.getByText('음역이 좁아요')).toBeVisible();
    expect(screen.getByText('주의')).toBeVisible();
    expect(screen.getByText(/측정값 3.2반음 · 기준 4반음 미만/)).toBeVisible();
    expect(screen.queryByText(/metric:|narrow_range|pyin-1|gemini-2.5-flash/)).toBeNull();
    expect(screen.getByText('Breath')).toBeVisible();
    expect(screen.getByText('breath.md')).toBeVisible();
    expect(screen.getByText('조용한 어택으로 시작하세요.')).toBeVisible();
  });

  function showSession(session: SessionResponse) {
    mocks.apiFetch.mockResolvedValue({ items: [session], nextCursor: null });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <FeedbackRequestsProvider>
          <SessionsClient />
        </FeedbackRequestsProvider>
      </QueryClientProvider>,
    );
  }

  it.each([
    [null, 4.5, '이번 분석 기준에서 표시할 약점이 없습니다.'],
    [null, null, '음높이를 충분히 찾지 못해 약점을 판단하지 못했습니다.'],
  ])(
    'hides stale feedback when there are no flags (pitch %s, sustain %s)',
    async (pitch, sustain, message) => {
      mocks.getFeedback.mockResolvedValue({ ...feedback, body: 'KB를 보강한 뒤 다시' });
      showSession({
        ...analyzedSession,
        metric: {
          ...analyzedSession.metric!,
          longestSustainS: sustain,
          pitchStabilityCents: pitch,
        },
        weaknessFlags: [],
      });

      expect(await screen.findByText(message)).toBeVisible();
      expect(screen.getAllByText('판단하지 못함').length).toBeGreaterThanOrEqual(1);
      expect(screen.queryByText(/KB를 보강/)).toBeNull();
      expect(screen.queryByRole('button', { name: '피드백 생성' })).toBeNull();
    },
  );

  it('shows that an hour-old pending upload did not finish', async () => {
    showSession({ ...analyzedSession, metric: null, status: 'pending', weaknessFlags: [] });

    expect(await screen.findByText(/업로드가 끝나지 않았습니다/)).toBeVisible();
    expect(screen.queryByText(/자동 갱신됩니다/)).toBeNull();
  });

  it('stops refetching when an unchanged pending session crosses an hour', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:59:59.000Z'));
    showSession({ ...analyzedSession, metric: null, status: 'pending', weaknessFlags: [] });
    await advance(10);
    expect(screen.getByText(/자동 갱신됩니다/)).toBeVisible();

    await advance(2_000);
    expect(screen.getByText(/업로드가 끝나지 않았습니다/)).toBeVisible();
    const polls = mocks.apiFetch.mock.calls.length;
    expect(polls).toBeGreaterThan(1);
    await advance(10_000);
    expect(mocks.apiFetch).toHaveBeenCalledTimes(polls);
  });

  it.each([
    ['audio_too_long', '녹음이 너무 깁니다.'],
    ['audio_unreadable', '녹음 파일을 읽을 수 없습니다.'],
    ['processing_failed', '분석에 실패했습니다.'],
    ['new_failure_code', '분석에 실패했습니다.'],
    [null, '분석에 실패했습니다.'],
  ])('provides a next step for failure code %s', async (failureReason, message) => {
    showSession({
      ...analyzedSession,
      failureReason,
      metric: null,
      status: 'failed',
      weaknessFlags: [],
    });

    expect(await screen.findByText(new RegExp(message))).toHaveTextContent(/올려 주세요/);
  });

  it.each(['grounded', 'no_evidence'] as const)(
    'shows when %s feedback was created',
    async (feedbackStatus) => {
      mocks.getFeedback.mockResolvedValue({ ...feedback, status: feedbackStatus });
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <FeedbackRequestsProvider>
            <SessionsClient />
          </FeedbackRequestsProvider>
        </QueryClientProvider>,
      );

      const createdAt = new Date(feedback.createdAt).toLocaleString();
      expect(await screen.findByText(`만든 시각: ${createdAt}`)).toBeVisible();
    },
  );

  async function requestFeedbackWithFakeTimers() {
    mocks.getFeedback.mockResolvedValue(null);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <FeedbackRequestsProvider>
          <SessionsClient />
        </FeedbackRequestsProvider>
      </QueryClientProvider>,
    );
    const button = await screen.findByRole('button', { name: '피드백 생성' });
    vi.useFakeTimers();
    fireEvent.click(button);
    await advance(0);
    expect(mocks.enqueueFeedback).toHaveBeenCalledWith('session-1', false);
  }

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  it('shows the missing model and enables retry on the next status check', async () => {
    await regenerateFeedbackWithFakeTimers();
    serverRequests.set('session-1', requestStatus('failed', 'model_not_found'));
    await advance(2_100);

    expect(screen.getByText(/모델을 찾을 수 없습니다/)).toBeVisible();
    expect(screen.getByText(feedback.body)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await advance(10);
    expect(mocks.enqueueFeedback).toHaveBeenCalledTimes(2);
  });

  it('does not complete the latest request when an older request changes the feedback body', async () => {
    await regenerateFeedbackWithFakeTimers();
    serverRequests.set('session-1', requestStatus('retrying', null, 'request-2'));
    mocks.getFeedback.mockResolvedValue({
      ...feedback,
      body: '앞선 요청의 결과',
      id: 'feedback-old',
    });
    await advance(2_100);
    expect(screen.getByRole('button', { name: '피드백 다시 시도 중...' })).toBeDisabled();

    serverRequests.set('session-1', requestStatus('failed', 'future_code', 'request-2'));
    await advance(2_100);
    expect(screen.getByText('피드백 생성에 실패했습니다.')).toBeVisible();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeEnabled();
    expect(screen.getByText(feedback.body)).toBeVisible();
  });

  it('extends the retry deadline from the latest failed attempt and refreshes the result on success', async () => {
    await regenerateFeedbackWithFakeTimers();
    serverRequests.set('session-1', requestStatus('retrying'));
    await advance(10 * 60_000);
    serverRequests.set('session-1', {
      ...serverRequests.get('session-1')!,
      updatedAt: new Date().toISOString(),
    });
    await advance(11 * 60_000);
    expect(screen.queryByText(/응답이 없습니다/)).toBeNull();
    expect(screen.getByRole('button', { name: '피드백 다시 시도 중...' })).toBeDisabled();

    mocks.getFeedback.mockResolvedValue({ ...feedback, body: '복구 뒤 피드백', id: 'feedback-2' });
    finishRequest();
    await advance(15_100);
    expect(screen.getByText('복구 뒤 피드백')).toBeVisible();
  });

  it('keeps checking slowly instead of asking for a retry after two minutes', async () => {
    await requestFeedbackWithFakeTimers();
    await advance(120_000);

    expect(screen.getByText(/아직 처리 중입니다/)).toBeVisible();
    // A second request would only queue the same job again.
    expect(screen.getByRole('button', { name: '피드백 생성 중...' })).toBeDisabled();

    const callsBefore = mocks.getFeedbackRequest.mock.calls.length;
    await advance(60_000);
    expect(mocks.getFeedbackRequest.mock.calls.length - callsBefore).toBe(4);

    mocks.getFeedback.mockResolvedValue(feedback);
    finishRequest();
    await advance(16_000);
    expect(screen.getByText('호흡 압력을 먼저 안정화하세요.')).toBeVisible();
    expect(screen.getByRole('button', { name: '피드백 생성' })).toBeEnabled();
  });

  it('stops checking and allows a new request after twenty minutes', async () => {
    await requestFeedbackWithFakeTimers();
    await advance(19 * 60_000);
    expect(screen.getByRole('button', { name: '피드백 생성 중...' })).toBeDisabled();

    await advance(60_000);
    expect(screen.getByText(/응답이 없습니다/)).toBeVisible();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeEnabled();

    const callsAfter = mocks.getFeedbackRequest.mock.calls.length;
    await advance(60_000);
    expect(mocks.getFeedbackRequest.mock.calls.length).toBe(callsAfter);
  });

  it('forces regeneration when the session already has grounded feedback', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <FeedbackRequestsProvider>
          <SessionsClient />
        </FeedbackRequestsProvider>
      </QueryClientProvider>,
    );
    await screen.findByText('호흡 압력을 먼저 안정화하세요.');

    fireEvent.click(screen.getByRole('button', { name: '피드백 생성' }));

    // Without force the RAG worker returns the cached row for an unchanged
    // flags hash, so the button would silently produce the same body.
    await waitFor(() => expect(mocks.enqueueFeedback).toHaveBeenCalledWith('session-1', true));
  });

  async function regenerateFeedbackWithFakeTimers() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <FeedbackRequestsProvider>
          <SessionsClient />
        </FeedbackRequestsProvider>
      </QueryClientProvider>,
    );
    await screen.findByText('호흡 압력을 먼저 안정화하세요.');
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: '피드백 생성' }));
    await advance(0);
    expect(mocks.enqueueFeedback).toHaveBeenCalledWith('session-1', true);
  }

  it('waits for the request to succeed while still showing the previous feedback', async () => {
    await regenerateFeedbackWithFakeTimers();
    const callsBefore = mocks.getFeedbackRequest.mock.calls.length;
    await advance(10_000);

    expect(mocks.getFeedbackRequest.mock.calls.length - callsBefore).toBe(5);
    expect(screen.getByText('호흡 압력을 먼저 안정화하세요.')).toBeVisible();
    expect(screen.getByText(/새 피드백을 만드는 중입니다/)).toBeVisible();
    const button = screen.getByRole('button', { name: '피드백 생성 중...' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(mocks.enqueueFeedback).toHaveBeenCalledTimes(1);

    mocks.getFeedback.mockResolvedValue({
      ...feedback,
      body: '어택을 더 부드럽게 시작하세요.',
      id: 'feedback-2',
    });
    finishRequest();
    // One poll interval, plus time for the query result to reach the component.
    await advance(2_100);
    expect(screen.getByText('어택을 더 부드럽게 시작하세요.')).toBeVisible();
    expect(screen.queryByText('호흡 압력을 먼저 안정화하세요.')).toBeNull();
    expect(screen.queryByText(/새 피드백을 만드는 중입니다/)).toBeNull();
    expect(screen.getByRole('button', { name: '피드백 생성' })).toBeEnabled();

    const callsAfter = mocks.getFeedback.mock.calls.length;
    await advance(60_000);
    expect(mocks.getFeedback.mock.calls.length).toBe(callsAfter);
  });

  it('shows a new creation time when the regenerated text is the same', async () => {
    await regenerateFeedbackWithFakeTimers();
    const before = new Date(feedback.createdAt).toLocaleString();
    expect(screen.getByText(`만든 시각: ${before}`)).toBeVisible();

    const createdAt = '2026-01-01T00:05:00.000Z';
    mocks.getFeedback.mockResolvedValue({ ...feedback, createdAt, id: 'feedback-2' });
    finishRequest();
    await advance(2_100);
    const after = new Date(createdAt).toLocaleString();
    expect(screen.getByText(`만든 시각: ${after}`)).toBeVisible();
    expect(screen.queryByText(`만든 시각: ${before}`)).toBeNull();
    expect(screen.getByText('호흡 압력을 먼저 안정화하세요.')).toBeVisible();
  });

  it('keeps the previous feedback when regeneration never finishes', async () => {
    await regenerateFeedbackWithFakeTimers();
    await advance(120_000);
    expect(screen.getByText(/아직 처리 중입니다/)).toBeVisible();
    expect(screen.getByText('호흡 압력을 먼저 안정화하세요.')).toBeVisible();

    await advance(18 * 60_000);
    expect(screen.getByText(/응답이 없습니다/)).toBeVisible();
    expect(screen.getByText('호흡 압력을 먼저 안정화하세요.')).toBeVisible();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeEnabled();

    const callsAfter = mocks.getFeedback.mock.calls.length;
    await advance(60_000);
    expect(mocks.getFeedback.mock.calls.length).toBe(callsAfter);
  });

  it('keeps the previous feedback when the API returns none while waiting', async () => {
    // Reindexing a cited document deletes the row before the worker replaces it.
    await regenerateFeedbackWithFakeTimers();
    mocks.getFeedback.mockResolvedValue(null);
    await advance(2_100);
    expect(screen.getByText('호흡 압력을 먼저 안정화하세요.')).toBeVisible();
    expect(screen.getByText(/새 피드백을 만드는 중입니다/)).toBeVisible();

    await advance(118_000);
    await advance(18 * 60_000);
    expect(screen.getByText(/응답이 없습니다/)).toBeVisible();
    expect(screen.getByText('호흡 압력을 먼저 안정화하세요.')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await advance(0);
    expect(mocks.enqueueFeedback).toHaveBeenLastCalledWith('session-1', true);
  });

  async function renderTwoSessions() {
    const other = { ...analyzedSession, id: 'session-2', originalFilename: 'other.wav' };
    mocks.apiFetch.mockResolvedValue({ items: [analyzedSession, other], nextCursor: null });
    mocks.getFeedback.mockImplementation((id: string) =>
      Promise.resolve(
        id === 'session-1'
          ? feedback
          : { ...feedback, body: '다른 세션의 피드백', id: 'feedback-other', sessionId: id },
      ),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ui = () => (
      <QueryClientProvider client={queryClient}>
        <FeedbackRequestsProvider>
          <SessionsClient />
        </FeedbackRequestsProvider>
      </QueryClientProvider>
    );
    const view = render(ui());
    await screen.findByText('호흡 압력을 먼저 안정화하세요.');
    vi.useFakeTimers();
    return async (id: string) => {
      mocks.selectedId = id;
      view.rerender(ui());
      await advance(10);
    };
  }

  it('waits for each session on its own', async () => {
    const select = await renderTwoSessions();
    fireEvent.click(screen.getByRole('button', { name: '피드백 생성' }));
    await advance(10);
    await select('session-2');
    expect(screen.getByText('다른 세션의 피드백')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '피드백 생성' }));
    await advance(10);

    await select('session-1');
    expect(screen.getByRole('button', { name: '피드백 생성 중...' })).toBeDisabled();
    // The first session reaches its deadline while the other one is on screen.
    await select('session-2');
    await advance(120_000);
    await advance(18 * 60_000);
    await select('session-1');
    expect(screen.getByText(/응답이 없습니다/)).toBeVisible();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeEnabled();
    expect(mocks.enqueueFeedback.mock.calls).toEqual([
      ['session-1', true],
      ['session-2', true],
    ]);
  });

  it('does not show a pending or failed request on another session', async () => {
    const select = await renderTwoSessions();
    let rejectRequest: (error: Error) => void = () => undefined;
    mocks.enqueueFeedback.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectRequest = reject;
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: '피드백 생성' }));
    await select('session-2');
    expect(screen.getByRole('button', { name: '피드백 생성' })).toBeEnabled();

    rejectRequest(new Error('요청을 넣지 못했습니다.'));
    await advance(10);
    expect(screen.queryByText('요청을 넣지 못했습니다.')).toBeNull();
    await select('session-1');
    expect(screen.getByText('요청을 넣지 못했습니다.')).toBeVisible();
    expect(screen.getByText('호흡 압력을 먼저 안정화하세요.')).toBeVisible();
  });

  // Like opening another page in the app: the page unmounts, the providers stay.
  async function openSessionThenLeave() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ui = (onSessionPage: boolean) => (
      <QueryClientProvider client={queryClient}>
        <FeedbackRequestsProvider>
          {onSessionPage ? <SessionsClient /> : <p>추세 화면</p>}
        </FeedbackRequestsProvider>
      </QueryClientProvider>
    );
    const view = render(ui(true));
    await screen.findByText('호흡 압력을 먼저 안정화하세요.');
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: '피드백 생성' }));
    await advance(10);
    view.rerender(ui(false));
    expect(screen.getByText('추세 화면')).toBeVisible();
    return async () => {
      view.rerender(ui(true));
      await advance(10);
    };
  }

  it('keeps waiting after the user visits another page', async () => {
    const comeBack = await openSessionThenLeave();
    await advance(30_000);
    await comeBack();
    expect(screen.getByText(/새 피드백을 만드는 중입니다/)).toBeVisible();
    expect(screen.getByRole('button', { name: '피드백 생성 중...' })).toBeDisabled();

    const callsBefore = mocks.getFeedbackRequest.mock.calls.length;
    await advance(10_000);
    expect(mocks.getFeedbackRequest.mock.calls.length - callsBefore).toBe(5);

    mocks.getFeedback.mockResolvedValue({ ...feedback, body: '새 본문', id: 'feedback-2' });
    finishRequest();
    await advance(2_100);
    expect(screen.getByText('새 본문')).toBeVisible();
    expect(screen.getByRole('button', { name: '피드백 생성' })).toBeEnabled();
    expect(mocks.enqueueFeedback).toHaveBeenCalledTimes(1);
  });

  it('shows feedback that arrived while the user was on another page', async () => {
    const comeBack = await openSessionThenLeave();
    mocks.getFeedback.mockResolvedValue({ ...feedback, body: '새 본문', id: 'feedback-2' });
    finishRequest();
    await advance(30_000);
    await comeBack();
    expect(screen.getByText('새 본문')).toBeVisible();
    expect(screen.queryByText(/만드는 중입니다/)).toBeNull();
    expect(screen.getByRole('button', { name: '피드백 생성' })).toBeEnabled();

    const callsAfter = mocks.getFeedback.mock.calls.length;
    await advance(60_000);
    expect(mocks.getFeedback.mock.calls.length).toBe(callsAfter);
  });

  it.each([
    [3 * 60_000, /아직 처리 중입니다/, '피드백 생성 중...'],
    [21 * 60_000, /응답이 없습니다/, '다시 시도'],
  ])('catches up on the time spent on another page (%i ms)', async (away, notice, button) => {
    const comeBack = await openSessionThenLeave();
    await advance(away);
    await comeBack();
    expect(screen.getByText(notice)).toBeVisible();
    expect(screen.getByText('호흡 압력을 먼저 안정화하세요.')).toBeVisible();
    expect(screen.getByRole('button', { name: button })).toBeVisible();
  });

  it.each(['accepted', 'rejected'])(
    'handles a request that is %s while the user is on another page',
    async (outcome) => {
      let settle: () => void = () => undefined;
      mocks.enqueueFeedback.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            settle = () =>
              outcome === 'accepted'
                ? resolve(acceptRequest())
                : reject(new Error('요청을 넣지 못했습니다.'));
          }),
      );
      const comeBack = await openSessionThenLeave();
      settle();
      await advance(10);
      await comeBack();
      if (outcome === 'accepted') {
        expect(screen.getByText(/새 피드백을 만드는 중입니다/)).toBeVisible();
        expect(screen.getByRole('button', { name: '피드백 생성 중...' })).toBeDisabled();
      } else {
        expect(screen.getByText('요청을 넣지 못했습니다.')).toBeVisible();
        expect(screen.getByRole('button', { name: '다시 시도' })).toBeEnabled();
      }
    },
  );

  it('ignores a first request that is accepted after the user logged in again', async () => {
    mocks.getFeedback.mockResolvedValue(null);
    let accept: () => void = () => undefined;
    mocks.enqueueFeedback.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          accept = () => resolve({ entryId: 'entry-1', status: 'queued' });
        }),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ui = () => (
      <QueryClientProvider client={queryClient}>
        <FeedbackRequestsProvider>
          <SessionsClient />
        </FeedbackRequestsProvider>
      </QueryClientProvider>
    );
    const view = render(ui());
    const button = await screen.findByRole('button', { name: '피드백 생성' });
    vi.useFakeTimers();
    fireEvent.click(button);
    await advance(10);

    // AuthProvider clears the query cache on logout and login.
    mocks.signedIn = false;
    queryClient.clear();
    view.rerender(ui());
    mocks.getFeedback.mockResolvedValue(feedback);
    mocks.signedIn = true;
    view.rerender(ui());
    await advance(100);
    expect(screen.getByText('호흡 압력을 먼저 안정화하세요.')).toBeVisible();

    const callsBefore = mocks.getFeedback.mock.calls.length;
    accept();
    await advance(0);
    expect(queryClient.getQueryData(['feedback', 'session-1'])).toEqual(feedback);
    await advance(10_000);
    expect(mocks.getFeedback.mock.calls.length).toBe(callsBefore);
    expect(screen.getByRole('button', { name: '피드백 생성' })).toBeEnabled();
  });

  it.each([
    ['the previous feedback is loaded', feedback],
    ['nothing is loaded yet', undefined],
  ])('checks for the result even if an earlier check hangs while %s', async (_name, loaded) => {
    const hanging = () => new Promise<never>(() => undefined);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    if (loaded === undefined) {
      mocks.getFeedback.mockImplementation(hanging);
    }
    render(
      <QueryClientProvider client={queryClient}>
        <FeedbackRequestsProvider>
          <SessionsClient />
        </FeedbackRequestsProvider>
      </QueryClientProvider>,
    );
    const button = await screen.findByRole('button', { name: '피드백 생성' });
    if (loaded !== undefined) {
      await screen.findByText(loaded.body);
      mocks.getFeedback.mockImplementation(hanging);
      void queryClient.invalidateQueries({ queryKey: ['feedback', 'session-1'] });
    }
    vi.useFakeTimers();
    mocks.getFeedback.mockResolvedValue({ ...feedback, body: '새 본문', id: 'feedback-2' });
    mocks.enqueueFeedback.mockImplementationOnce(() => {
      const accepted = acceptRequest();
      finishRequest();
      return Promise.resolve(accepted);
    });
    fireEvent.click(button);
    await advance(2_100);
    expect(screen.getByText('새 본문')).toBeVisible();
    expect(screen.getByRole('button', { name: '피드백 생성' })).toBeEnabled();
  });

  it('allows a new request when the first one never gets a reply', async () => {
    mocks.enqueueFeedback.mockImplementationOnce(() => new Promise(() => undefined));
    const comeBack = await openSessionThenLeave();
    await advance(19 * 60_000);
    await comeBack();
    expect(screen.getByRole('button', { name: '피드백 생성 중...' })).toBeDisabled();

    await advance(60_000);
    expect(screen.getByText(/응답이 없습니다/)).toBeVisible();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeEnabled();
  });

  it.each([
    ['accepted', 'accepted'],
    ['rejected', 'accepted'],
    ['accepted', 'rejected'],
    ['rejected', 'rejected'],
  ])('ignores a first request %s late, after a retry was %s', async (first, retry) => {
    const accepted = { entryId: 'entry-1', requestId: 'request-old', status: 'queued' };
    let settleFirst: () => void = () => undefined;
    mocks.enqueueFeedback.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          settleFirst = () =>
            first === 'accepted' ? resolve(accepted) : reject(new Error('앞 요청 실패'));
        }),
    );
    const comeBack = await openSessionThenLeave();
    await advance(20 * 60_000);
    await comeBack();
    if (retry === 'rejected') {
      mocks.enqueueFeedback.mockRejectedValueOnce(new Error('다시 요청 실패'));
    }
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await advance(10);
    await advance(130_000);
    const showsRetry = () => {
      expect(screen.queryByText('앞 요청 실패')).toBeNull();
      if (retry === 'accepted') {
        expect(screen.getByText(/아직 처리 중입니다/)).toBeVisible();
        expect(screen.getByRole('button', { name: '피드백 생성 중...' })).toBeDisabled();
      } else {
        expect(screen.getByText('다시 요청 실패')).toBeVisible();
        expect(screen.getByRole('button', { name: '다시 시도' })).toBeEnabled();
      }
    };
    showsRetry();
    settleFirst();
    await advance(10);
    showsRetry();
    expect(mocks.enqueueFeedback).toHaveBeenCalledTimes(2);

    if (retry === 'accepted') {
      mocks.getFeedback.mockResolvedValue({ ...feedback, body: '새 본문', id: 'feedback-2' });
      finishRequest();
      await advance(15_100);
      expect(screen.getByText('새 본문')).toBeVisible();
    }
  });

  it.each(['accepted', 'rejected'])(
    'finishes when the server reports success before the POST is %s',
    async (outcome) => {
      let settle: () => void = () => undefined;
      mocks.enqueueFeedback.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            settle = () =>
              outcome === 'accepted'
                ? resolve({ entryId: 'entry-1', requestId: 'request-1', status: 'queued' })
                : reject(new Error('늦은 실패'));
          }),
      );
      const comeBack = await openSessionThenLeave();
      mocks.getFeedback.mockResolvedValue({ ...feedback, body: '새 본문', id: 'feedback-2' });
      finishRequest();
      await advance(30_000);
      await comeBack();
      const showsResult = () => {
        expect(screen.getByText('새 본문')).toBeVisible();
        expect(screen.getByRole('button', { name: '피드백 생성' })).toBeEnabled();
        expect(screen.queryByText('늦은 실패')).toBeNull();
      };
      showsResult();
      settle();
      await advance(10);
      showsResult();
    },
  );

  it('waits again when a request is accepted after the checks stopped', async () => {
    let accept: () => void = () => undefined;
    mocks.enqueueFeedback.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          accept = () => resolve(acceptRequest());
        }),
    );
    const comeBack = await openSessionThenLeave();
    await advance(20 * 60_000);
    await comeBack();
    expect(screen.getByText(/응답이 없습니다/)).toBeVisible();
    await act(() => {
      accept();
      return Promise.resolve();
    });
    await advance(10);
    expect(screen.queryByText(/응답이 없습니다/)).toBeNull();
    expect(screen.getByText(/새 피드백을 만드는 중입니다/)).toBeVisible();
  });

  it('shows a fresh upload instead of the session pinned by a stale ?id=', async () => {
    const uploaded: SessionResponse = {
      ...analyzedSession,
      id: 'session-2',
      metric: null,
      memo: '<b>두 번째 녹음</b>',
      originalFilename: 'new-take.wav',
      songTitle: '여름밤',
      status: 'uploaded',
      weaknessFlags: [],
    };
    mocks.uploadAudioFile.mockResolvedValue(uploaded);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <FeedbackRequestsProvider>
          <SessionsClient />
        </FeedbackRequestsProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole('button', { name: '피드백 생성' });

    const input = document.querySelector('input[name="audio"]') as HTMLInputElement;
    const file = new File(['a'], 'new-take.wav', { type: 'audio/wav' });
    Object.defineProperty(input, 'files', {
      value: [file],
    });
    fireEvent.change(screen.getByRole('textbox', { name: /곡 이름/ }), {
      target: { value: uploaded.songTitle },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /메모/ }), {
      target: { value: uploaded.memo },
    });
    fireEvent.submit(input.closest('form') as HTMLFormElement);

    // useSearchParams still reports id=session-1 here, exactly the case where
    // the URL param used to hide the new upload's progress.
    await waitFor(() => expect(screen.getByText('분석 중입니다.', { exact: false })).toBeVisible());
    expect(mocks.replace).toHaveBeenCalledWith('/sessions?id=session-2');
    expect(mocks.uploadAudioFile).toHaveBeenCalledWith(file, {
      memo: uploaded.memo,
      songTitle: uploaded.songTitle,
    });
    expect(screen.getAllByText('여름밤')).toHaveLength(2);
    expect(screen.getAllByText('<b>두 번째 녹음</b>')).toHaveLength(2);
  });
});
