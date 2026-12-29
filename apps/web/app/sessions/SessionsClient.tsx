'use client';

import {
  type InfiniteData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';

import { apiFetch } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { type FeedbackRequest, useFeedbackRequests } from '../../lib/feedback-requests';
import {
  enqueueFeedback,
  getFeedback,
  shouldPollSessions,
  uploadAudioFile,
} from '../../lib/sessions';
import type {
  FeedbackResponse,
  SessionMetricResponse,
  SessionPageResponse,
  SessionResponse,
} from '../../lib/types';

const METRIC_ROWS: Array<{
  key: keyof Omit<SessionMetricResponse, 'createdAt' | 'id'>;
  label: string;
  unit?: string;
}> = [
  { key: 'analyzerVersion', label: '분석 버전' },
  { key: 'pitchStabilityCents', label: 'Pitch stability', unit: 'cents' },
  { key: 'f0MinHz', label: '최저 F0', unit: 'Hz' },
  { key: 'f0MaxHz', label: '최고 F0', unit: 'Hz' },
  { key: 'longestSustainS', label: '최장 지속', unit: 's' },
  { key: 'dynamicRangeSt', label: 'Dynamic range', unit: 'st' },
  { key: 'voicedRatio', label: 'Voiced ratio' },
  { key: 'durationS', label: '분석 길이', unit: 's' },
  { key: 'voicedFrameCount', label: 'Voiced frames' },
];
const FEEDBACK_SLOW_MS = 2 * 60_000;
// The RAG worker gives up on a failing job after about 15 minutes, or later when
// jobs queue up behind it. The API does not report that, so the client stops here.
const FEEDBACK_GIVE_UP_MS = 20 * 60_000;

export function SessionsClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const selectedFromUrl = searchParams.get('id');
  const { status, user } = useAuth();
  const [uploadedSessionId, setUploadedSessionId] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [feedbackRequests, setFeedbackRequests] = useFeedbackRequests();
  // A fresh upload outranks the URL: every list entry is a `?id=` link, so once
  // the user has opened any session the param would otherwise pin the detail
  // pane to the old one and hide the new upload's analysis progress. Clicking a
  // list entry clears the upload selection and hands control back to the URL.
  const selectedId = uploadedSessionId ?? selectedFromUrl;

  const sessionsQuery = useInfiniteQuery<
    SessionPageResponse,
    Error,
    InfiniteData<SessionPageResponse, string | null>,
    readonly ['sessions', string | undefined],
    string | null
  >({
    enabled: status === 'authenticated' && user !== null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      apiFetch<SessionPageResponse>(
        `/v1/sessions?limit=20${pageParam === null ? '' : `&cursor=${encodeURIComponent(pageParam)}`}`,
      ),
    queryKey: ['sessions', user?.id] as const,
    refetchInterval: (query) =>
      shouldPollSessions(query.state.data?.pages.flatMap((page) => page.items)) ? 2_000 : false,
  });
  const sessions = sessionsQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const selected = sessions.find((session) => session.id === selectedId) ?? null;
  const feedbackRequest = selected === null ? undefined : feedbackRequests[selected.id];
  const feedbackQuery = useQuery({
    enabled: selected?.status === 'analyzed',
    queryFn: () => getFeedback(selected?.id ?? ''),
    queryKey: ['feedback', selected?.id],
    refetchInterval: (query) => {
      if (
        !isAwaitingFeedback(feedbackRequest) ||
        isNewFeedback(query.state.data, feedbackRequest.previous)
      ) {
        return false;
      }
      return feedbackRequest.phase === 'slow' ? 15_000 : 2_000;
    },
    // Otherwise a hidden tab stops checking but still reaches the give-up timer.
    refetchIntervalInBackground: true,
  });

  const feedbackArrived =
    feedbackRequest !== undefined && isNewFeedback(feedbackQuery.data, feedbackRequest.previous);

  useEffect(() => {
    if (feedbackArrived && selected !== null) {
      setFeedbackRequests((current) =>
        Object.fromEntries(Object.entries(current).filter(([id]) => id !== selected.id)),
      );
    }
  }, [feedbackArrived, selected?.id]);

  // Runs for every waiting session, not only the one on screen.
  useEffect(() => {
    const deadlines = Object.values(feedbackRequests).filter(hasDeadline).map(nextDeadline);
    if (deadlines.length === 0) {
      return;
    }
    const timer = window.setTimeout(
      () => {
        // Read the clock here: state updaters must stay pure, and StrictMode
        // invokes them twice.
        const now = Date.now();
        setFeedbackRequests((current) =>
          Object.fromEntries(
            Object.entries(current).map(([id, request]) => [
              id,
              advanceFeedbackRequest(request, now),
            ]),
          ),
        );
      },
      Math.max(0, Math.min(...deadlines) - Date.now()),
    );

    return () => window.clearTimeout(timer);
  }, [feedbackRequests]);

  async function handleUpload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setUploadError(null);
    const form = event.currentTarget;
    const fileInput = form.elements.namedItem('audio') as HTMLInputElement | null;
    const file = fileInput?.files?.[0];

    if (file === undefined) {
      setUploadError('업로드할 음원 파일을 선택하세요.');
      return;
    }

    setUploading(true);
    try {
      const session = await uploadAudioFile(file);
      queryClient.setQueryData<InfiniteData<SessionPageResponse, string | null>>(
        ['sessions', user?.id],
        (current) => {
          if (current === undefined) {
            return {
              pageParams: [null],
              pages: [{ items: [session], nextCursor: null }],
            };
          }
          const [firstPage, ...remainingPages] = current.pages;
          return {
            ...current,
            pages: [
              {
                items: [
                  session,
                  ...(firstPage?.items.filter((item) => item.id !== session.id) ?? []),
                ],
                nextCursor: firstPage?.nextCursor ?? null,
              },
              ...remainingPages,
            ],
          };
        },
      );
      setUploadedSessionId(session.id);
      // Keep the URL shareable and consistent with what the detail pane shows.
      router.replace(`/sessions?id=${session.id}`);
      form.reset();
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : '음원 업로드에 실패했습니다.');
    } finally {
      setUploading(false);
    }
  }

  async function handleFeedbackRequest() {
    if (selected === null) {
      return;
    }

    const sessionId = selected.id;
    const previous = feedbackQuery.data ?? feedbackRequest?.previous ?? null;
    const id = Symbol();
    const requestedAt = Date.now();
    setFeedbackRequests((current) => ({
      ...current,
      [sessionId]: { error: null, id, phase: 'sending', previous, requestedAt },
    }));
    // The user can ask again after twenty minutes without a reply, so ignore a
    // reply once a newer request has replaced this one.
    const settle = (phase: 'waiting' | 'failed', error: string | null = null) => {
      const settledAt = Date.now();
      setFeedbackRequests((current) =>
        current[sessionId]?.id === id
          ? { ...current, [sessionId]: { error, id, phase, previous, requestedAt: settledAt } }
          : current,
      );
    };
    // Replace a check that is already running: polling would wait for it forever
    // if it hangs. Do this now, not after the reply, which may arrive after the
    // user logged out and in again.
    const queryKey = ['feedback', sessionId];
    void queryClient
      .cancelQueries({ queryKey })
      .then(() => queryClient.invalidateQueries({ queryKey }));
    try {
      // Without force the RAG worker returns the cached grounded feedback for an
      // unchanged flags hash, so re-requesting an existing result is a no-op.
      await enqueueFeedback(sessionId, previous !== null);
    } catch (error) {
      settle('failed', error instanceof Error ? error.message : '피드백 요청에 실패했습니다.');
      return;
    }
    // Polling starts from this state.
    settle('waiting');
  }

  if (status === 'loading') {
    return <div className="placeholder">세션을 불러오는 중...</div>;
  }

  if (status === 'unauthenticated') {
    return <div className="placeholder">로그인이 필요합니다.</div>;
  }

  return (
    <div className="stack">
      <section className="card">
        <h1>음원 분석</h1>
        <p className="muted">직접 녹음한 오디오를 업로드하면 분석 상태와 결과가 자동 갱신됩니다.</p>
        <form className="uploadForm" onSubmit={(event) => void handleUpload(event)}>
          <input accept="audio/*" className="input" name="audio" type="file" />
          <button className="button" disabled={uploading} type="submit">
            {uploading ? '업로드 중...' : '업로드하고 분석 시작'}
          </button>
        </form>
        {uploadError !== null ? <p className="error">{uploadError}</p> : null}
      </section>

      <section className="grid sessionGrid">
        <div className="card">
          <h2>세션 목록</h2>
          {sessionsQuery.isLoading ? <p className="muted">세션을 불러오는 중...</p> : null}
          {sessionsQuery.error instanceof Error ? (
            <p className="error">{sessionsQuery.error.message}</p>
          ) : null}
          {sessionsQuery.data !== undefined && sessions.length === 0 ? (
            <p className="muted">아직 업로드한 세션이 없습니다.</p>
          ) : null}
          {sessions.length > 0 ? (
            <>
              <ul className="sessionList">
                {sessions.map((session) => (
                  <li key={session.id}>
                    <Link
                      href={`/sessions?id=${session.id}`}
                      onClick={() => setUploadedSessionId(null)}
                    >
                      <strong>{session.originalFilename ?? '이름 없는 녹음'}</strong>
                      <span className={`statusBadge status-${session.status}`}>
                        {session.status}
                      </span>
                      <small>{new Date(session.createdAt).toLocaleString()}</small>
                    </Link>
                  </li>
                ))}
              </ul>
              {sessionsQuery.hasNextPage ? (
                <button
                  className="button buttonSecondary"
                  disabled={sessionsQuery.isFetchingNextPage}
                  onClick={() => void sessionsQuery.fetchNextPage()}
                  type="button"
                >
                  {sessionsQuery.isFetchingNextPage ? '불러오는 중...' : '더 보기'}
                </button>
              ) : null}
            </>
          ) : null}
        </div>

        <div className="card sessionDetail">
          <h2>세션 상세</h2>
          {selected === null ? (
            <p className="muted">목록에서 세션을 선택하거나 새 음원을 업로드하세요.</p>
          ) : (
            <SessionDetail
              feedback={feedbackQuery.data ?? feedbackRequest?.previous}
              feedbackError={
                feedbackRequest?.error ??
                (feedbackQuery.error instanceof Error ? feedbackQuery.error.message : null)
              }
              feedbackQueued={isAwaitingFeedback(feedbackRequest) && !feedbackArrived}
              feedbackSlow={feedbackRequest?.phase === 'slow'}
              onFeedbackRequest={() => void handleFeedbackRequest()}
              queueingFeedback={feedbackRequest?.phase === 'sending'}
              session={selected}
            />
          )}
        </div>
      </section>
    </div>
  );
}

function SessionDetail({
  feedback,
  feedbackError,
  feedbackQueued,
  feedbackSlow,
  onFeedbackRequest,
  queueingFeedback,
  session,
}: {
  feedback: FeedbackResponse | null | undefined;
  feedbackError: string | null;
  feedbackQueued: boolean;
  feedbackSlow: boolean;
  onFeedbackRequest: () => void;
  queueingFeedback: boolean;
  session: SessionResponse;
}) {
  return (
    <div className="stack compactStack">
      <div>
        <strong>{session.originalFilename ?? session.id}</strong>{' '}
        <span className={`statusBadge status-${session.status}`}>{session.status}</span>
      </div>
      {session.status === 'failed' ? (
        <p className="error">분석에 실패했습니다. 잠시 후 다시 업로드해 주세요.</p>
      ) : null}
      {session.status !== 'analyzed' && session.status !== 'failed' ? (
        <p className="muted">분석 중입니다. 완료될 때까지 이 화면이 자동 갱신됩니다.</p>
      ) : null}

      <section>
        <h3>분석 지표</h3>
        {session.metric === null ? (
          <p className="muted">아직 생성된 지표가 없습니다.</p>
        ) : (
          <dl className="metricGrid">
            {METRIC_ROWS.map(({ key, label, unit }) => (
              <div key={key}>
                <dt>{label}</dt>
                <dd>
                  {session.metric?.[key] ?? '-'} {session.metric?.[key] === null ? '' : unit}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      <section>
        <h3>약점 플래그</h3>
        {session.weaknessFlags.length === 0 ? (
          <p className="muted">감지된 약점 플래그가 없습니다.</p>
        ) : (
          <div className="flagList">
            {session.weaknessFlags.map((flag) => (
              <article className="flagCard" key={flag.id}>
                <strong>{flag.tag}</strong>
                <span className="statusBadge">{flag.severity}</span>
                <p>{formatEvidence(flag.evidence)}</p>
              </article>
            ))}
          </div>
        )}
      </section>

      {session.status === 'analyzed' ? (
        <section>
          <div className="sectionHeader">
            <h3>근거 기반 피드백</h3>
            <button
              className="button buttonSecondary"
              disabled={queueingFeedback || feedbackQueued}
              onClick={() => void onFeedbackRequest()}
              type="button"
            >
              {queueingFeedback || feedbackQueued ? '피드백 생성 중...' : '피드백 생성'}
            </button>
          </div>
          {feedbackError !== null ? <p className="error">{feedbackError}</p> : null}
          {feedback === undefined || feedback === null ? (
            <p className="muted">
              {!feedbackQueued
                ? '아직 생성된 피드백이 없습니다.'
                : feedbackSlow
                  ? '아직 처리 중입니다. 완료되면 자동으로 표시되니 다시 요청하지 않아도 됩니다.'
                  : 'RAG 워커가 근거를 검색하고 있습니다.'}
            </p>
          ) : (
            <>
              {feedbackQueued ? (
                <p className="muted">
                  {feedbackSlow
                    ? '아직 처리 중입니다. 완료되면 새 피드백으로 바뀌니 다시 요청하지 않아도 됩니다.'
                    : '새 피드백을 만드는 중입니다. 완료될 때까지 이전 피드백을 보여 줍니다.'}
                </p>
              ) : null}
              <FeedbackCard feedback={feedback} />
            </>
          )}
        </section>
      ) : null}
    </div>
  );
}

function FeedbackCard({ feedback }: { feedback: FeedbackResponse }) {
  return (
    <article className="feedbackCard">
      <div className="sectionHeader">
        <span className="statusBadge">{feedback.status}</span>
        <small className="muted">{feedback.model}</small>
      </div>
      <small className="muted">만든 시각: {new Date(feedback.createdAt).toLocaleString()}</small>
      <p>{feedback.body}</p>
      <h4>출처</h4>
      {feedback.citations.length === 0 ? (
        <p className="muted">검색 임계값을 넘긴 근거가 없어 출처가 없습니다.</p>
      ) : (
        <ol className="citationList">
          {feedback.citations.map((citation) => (
            <li key={citation.chunkId}>
              <strong>{citation.docTitle}</strong>
              <code>{citation.sourcePath}</code>
              <p>{citation.snippet}</p>
            </li>
          ))}
        </ol>
      )}
    </article>
  );
}

// The worker replaces the row when it regenerates, so the id always changes. Until
// then the API keeps returning the previous feedback.
function isNewFeedback(
  feedback: FeedbackResponse | null | undefined,
  previous: FeedbackResponse | null,
): boolean {
  return feedback !== null && feedback !== undefined && feedback.id !== previous?.id;
}

function isAwaitingFeedback(request: FeedbackRequest | undefined): request is FeedbackRequest {
  return request?.phase === 'waiting' || request?.phase === 'slow';
}

// A request without a reply also expires. Otherwise the button would stay disabled.
function hasDeadline(request: FeedbackRequest): boolean {
  return request.phase === 'sending' || isAwaitingFeedback(request);
}

function nextDeadline(request: FeedbackRequest): number {
  return (
    request.requestedAt + (request.phase === 'waiting' ? FEEDBACK_SLOW_MS : FEEDBACK_GIVE_UP_MS)
  );
}

function advanceFeedbackRequest(request: FeedbackRequest, now: number): FeedbackRequest {
  if (!hasDeadline(request) || now < nextDeadline(request)) {
    return request;
  }
  if (now < request.requestedAt + FEEDBACK_GIVE_UP_MS) {
    return { ...request, phase: 'slow' };
  }
  return {
    ...request,
    error:
      request.previous === null
        ? '아직 결과가 없어 자동 확인을 멈췄습니다. 잠시 뒤 새로고침해도 없으면 다시 요청해 주세요.'
        : '아직 새 결과가 없어 자동 확인을 멈췄습니다. 잠시 뒤 새로고침해도 그대로면 다시 요청해 주세요.',
    phase: 'stopped',
  };
}

function formatEvidence(evidence: Record<string, unknown>): string {
  return Object.entries(evidence)
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join(' · ');
}
