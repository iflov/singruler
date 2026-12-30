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
  formatEvidence,
  sessionFailureMessage,
  sessionStatusLabel,
  severityLabel,
  weaknessLabel,
} from '../../lib/session-display';
import {
  enqueueFeedback,
  getFeedback,
  getFeedbackRequest,
  isExpiredUpload,
  shouldPollSessions,
  uploadAudioFile,
} from '../../lib/sessions';
import {
  type FeedbackRequestResponse,
  type FeedbackResponse,
  type SessionPageResponse,
  type SessionResponse,
  TREND_METRIC_LABELS,
} from '../../lib/types';

const METRIC_ROWS = [
  ['pitchStabilityCents', 'pitch_stability_cents'],
  ['longestSustainS', 'longest_sustain_s'],
  ['f0MinHz', 'f0_min_hz'],
  ['f0MaxHz', 'f0_max_hz'],
  ['dynamicRangeSt', 'dynamic_range_st'],
  ['voicedRatio', 'voiced_ratio'],
  ['durationS', 'duration_s'],
  ['voicedFrameCount', 'voiced_frame_count'],
] as const;
const FEEDBACK_SLOW_MS = 2 * 60_000;
const FEEDBACK_GIVE_UP_MS = 20 * 60_000;
const FEEDBACK_NO_RESPONSE = '응답이 없습니다. 잠시 뒤 다시 시도해 주세요.';

export function SessionsClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const selectedFromUrl = searchParams.get('id');
  const { status, user } = useAuth();
  const [uploadedSessionId, setUploadedSessionId] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [feedbackClock, setFeedbackClock] = useState(Date.now);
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
  // Subscribe to successful polls even when their data is unchanged. A pending
  // session can expire without a server-side status update.
  const sessionNow = Math.max(Date.now(), sessionsQuery.dataUpdatedAt);
  const selected = sessions.find((session) => session.id === selectedId) ?? null;
  const feedbackSessionId = selected?.id;
  const feedbackEnabled =
    status === 'authenticated' &&
    selected?.status === 'analyzed' &&
    selected.weaknessFlags.length > 0;
  const submission =
    feedbackSessionId === undefined ? undefined : feedbackRequests[feedbackSessionId];
  const submissionId = submission?.id;
  const submissionPhase = submission?.phase;
  const requestQuery = useQuery({
    enabled: feedbackEnabled,
    queryFn: () => getFeedbackRequest(feedbackSessionId ?? ''),
    queryKey: ['feedback-request', feedbackSessionId],
    refetchInterval: (query) => {
      const now = Date.now();
      const startedAt = activeRequestStart(query.state.data);
      if (startedAt !== null && now < startedAt + FEEDBACK_GIVE_UP_MS) {
        return now < startedAt + FEEDBACK_SLOW_MS ? 2_000 : 15_000;
      }
      return submission !== undefined &&
        submission.error === null &&
        !hasObservedRequest(submission, query.state.data) &&
        now < submission.requestedAt + FEEDBACK_GIVE_UP_MS
        ? 2_000
        : false;
    },
    refetchIntervalInBackground: true,
  });
  const feedbackQuery = useQuery({
    enabled: feedbackEnabled,
    queryFn: () => getFeedback(feedbackSessionId ?? ''),
    queryKey: ['feedback', feedbackSessionId],
  });

  const latestRequest = requestQuery.data;
  const succeededRequestId = latestRequest?.status === 'succeeded' ? latestRequest.id : undefined;
  const updatedSinceSubmit = hasObservedRequest(submission, latestRequest);
  const awaitingSubmission =
    submission !== undefined && submission.error === null && !updatedSinceSubmit;
  const now = Math.max(sessionNow, feedbackClock, requestQuery.dataUpdatedAt);
  const startedAt = activeRequestStart(latestRequest);
  const requestDeadline = startedAt === null ? null : startedAt + FEEDBACK_GIVE_UP_MS;
  const submissionDeadline = awaitingSubmission
    ? submission.requestedAt + FEEDBACK_GIVE_UP_MS
    : null;
  const queueingFeedback = submissionDeadline !== null && now < submissionDeadline;
  const feedbackQueued = requestDeadline !== null && now < requestDeadline;
  const feedbackSlow = startedAt !== null && now >= startedAt + FEEDBACK_SLOW_MS;
  const timedOut =
    (requestDeadline !== null && now >= requestDeadline) ||
    (submissionDeadline !== null && now >= submissionDeadline);
  const localError = updatedSinceSubmit ? null : (submission?.error ?? null);
  const requestError =
    latestRequest?.status === 'failed' ? feedbackFailureMessage(latestRequest.failureReason) : null;
  const failure = queueingFeedback
    ? null
    : (localError ?? (timedOut ? FEEDBACK_NO_RESPONSE : requestError));
  const visibleFeedback =
    feedbackQuery.data ?? (succeededRequestId === undefined ? submission?.previous : undefined);

  useEffect(() => {
    if (feedbackEnabled && submissionId !== undefined) {
      const queryKey = ['feedback-request', feedbackSessionId];
      // Refresh after the POST settles, even if the last status check hung.
      void queryClient
        .cancelQueries({ queryKey })
        .then(() => queryClient.invalidateQueries({ queryKey }));
    }
  }, [feedbackEnabled, feedbackSessionId, queryClient, submissionId, submissionPhase]);

  useEffect(() => {
    if (feedbackEnabled && succeededRequestId !== undefined) {
      const queryKey = ['feedback', feedbackSessionId];
      void queryClient
        .cancelQueries({ queryKey })
        .then(() => queryClient.invalidateQueries({ queryKey }));
    }
  }, [feedbackEnabled, feedbackSessionId, queryClient, succeededRequestId]);

  const nextDeadline = Math.min(
    queueingFeedback ? submissionDeadline : Infinity,
    feedbackQueued ? requestDeadline : Infinity,
    startedAt !== null && !feedbackSlow ? startedAt + FEEDBACK_SLOW_MS : Infinity,
  );
  useEffect(() => {
    if (Number.isFinite(nextDeadline)) {
      const timer = window.setTimeout(
        () => setFeedbackClock(Date.now()),
        Math.max(0, nextDeadline - Date.now()),
      );
      return () => window.clearTimeout(timer);
    }
  }, [nextDeadline]);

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
      const input = new FormData(form);
      const memo = input.get('memo');
      const songTitle = input.get('songTitle');
      const session = await uploadAudioFile(file, {
        memo: typeof memo === 'string' ? memo : '',
        songTitle: typeof songTitle === 'string' ? songTitle : '',
      });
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
    const previous = visibleFeedback ?? null;
    const id = Symbol();
    const sending = {
      error: null,
      id,
      phase: 'sending' as const,
      previous,
      previousRequestId: latestRequest === undefined ? undefined : (latestRequest?.id ?? null),
      requestedAt: Date.now(),
    };
    setFeedbackRequests((current) => ({
      ...current,
      [sessionId]: sending,
    }));
    const settle = (error: string | null, acceptedRequestId?: string) => {
      setFeedbackRequests((current) =>
        current[sessionId]?.id === id
          ? { ...current, [sessionId]: { ...sending, acceptedRequestId, error, phase: 'settled' } }
          : current,
      );
    };
    try {
      // Without force the RAG worker returns the cached grounded feedback for an
      // unchanged flags hash, so re-requesting an existing result is a no-op.
      const queued = await enqueueFeedback(sessionId, previous !== null);
      settle(null, queued.requestId);
    } catch (error) {
      settle(error instanceof Error ? error.message : '피드백 요청에 실패했습니다.');
    }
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
        <form className="uploadForm" onSubmit={(event) => void handleUpload(event)}>
          <label className="uploadField">
            내 녹음 파일
            <input accept="audio/*" className="input" name="audio" type="file" />
          </label>
          <label className="uploadField">
            곡 이름 (선택)
            <input className="input" name="songTitle" type="text" />
          </label>
          <label className="uploadField">
            한 줄 메모 (선택)
            <input className="input" name="memo" type="text" />
          </label>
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
                      <strong>
                        {session.songTitle ?? session.originalFilename ?? '이름 없는 녹음'}
                      </strong>
                      <span className={`statusBadge status-${session.status}`}>
                        {sessionStatusLabel(session, sessionNow)}
                      </span>
                      {session.memo ? <small className="sessionText">{session.memo}</small> : null}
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
              feedback={visibleFeedback}
              feedbackError={
                failure ??
                (feedbackQuery.error instanceof Error ? feedbackQuery.error.message : null)
              }
              feedbackQueued={feedbackQueued}
              feedbackRetrying={feedbackQueued && latestRequest?.status === 'retrying'}
              feedbackSlow={feedbackSlow}
              onFeedbackRequest={() => void handleFeedbackRequest()}
              queueingFeedback={queueingFeedback}
              retryFeedback={failure !== null}
              session={selected}
              sessionNow={sessionNow}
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
  feedbackRetrying,
  feedbackSlow,
  onFeedbackRequest,
  queueingFeedback,
  retryFeedback,
  session,
  sessionNow,
}: {
  feedback: FeedbackResponse | null | undefined;
  feedbackError: string | null;
  feedbackQueued: boolean;
  feedbackRetrying: boolean;
  feedbackSlow: boolean;
  onFeedbackRequest: () => void;
  queueingFeedback: boolean;
  retryFeedback: boolean;
  session: SessionResponse;
  sessionNow: number;
}) {
  const expiredUpload = isExpiredUpload(session, sessionNow);
  const analyzed = session.status === 'analyzed';
  const failed = session.status === 'failed';
  const hasWeaknesses = session.weaknessFlags.length > 0;
  const pitchUnknown =
    session.metric === null ||
    (session.metric.pitchStabilityCents === null && session.metric.longestSustainS === null);
  return (
    <div className="stack compactStack">
      <div>
        <strong className="sessionText">
          {session.songTitle ?? session.originalFilename ?? '이름 없는 녹음'}
        </strong>{' '}
        <span className={`statusBadge status-${session.status}`}>
          {sessionStatusLabel(session, sessionNow)}
        </span>
        {session.songTitle && session.originalFilename ? (
          <p className="muted">{session.originalFilename}</p>
        ) : null}
        {session.memo ? <p className="sessionText">{session.memo}</p> : null}
      </div>
      {failed ? <p className="error">{sessionFailureMessage(session.failureReason)}</p> : null}
      {expiredUpload ? (
        <p className="muted">업로드가 끝나지 않았습니다. 녹음 파일을 다시 올려 주세요.</p>
      ) : null}
      {shouldPollSessions([session], sessionNow) ? (
        <p className="muted">분석 중입니다. 완료될 때까지 이 화면이 자동 갱신됩니다.</p>
      ) : null}

      <section>
        <h3>분석 지표</h3>
        {session.metric === null ? (
          <p className="muted">아직 생성된 지표가 없습니다.</p>
        ) : (
          <dl className="metricGrid">
            {METRIC_ROWS.map(([key, label]) => (
              <div key={key}>
                <dt>{TREND_METRIC_LABELS[label]}</dt>
                <dd>{session.metric?.[key] ?? '판단하지 못함'}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      {analyzed ? (
        <section>
          <h3>약점</h3>
          {!hasWeaknesses ? (
            <p className="muted">
              {pitchUnknown
                ? '음높이를 충분히 찾지 못해 약점을 판단하지 못했습니다.'
                : '이번 분석 기준에서 표시할 약점이 없습니다.'}
            </p>
          ) : (
            <div className="flagList">
              {session.weaknessFlags.map((flag) => (
                <article className="flagCard" key={flag.id}>
                  <strong>{weaknessLabel(flag.tag)}</strong>
                  <span className="statusBadge">{severityLabel(flag.severity)}</span>
                  <p>{formatEvidence(flag.evidence)}</p>
                </article>
              ))}
            </div>
          )}
        </section>
      ) : null}

      {analyzed && hasWeaknesses ? (
        <section>
          <div className="sectionHeader">
            <h3>근거 기반 피드백</h3>
            <button
              className="button buttonSecondary"
              disabled={queueingFeedback || feedbackQueued}
              onClick={() => void onFeedbackRequest()}
              type="button"
            >
              {feedbackRetrying
                ? '피드백 다시 시도 중...'
                : queueingFeedback || feedbackQueued
                  ? '피드백 생성 중...'
                  : retryFeedback
                    ? '다시 시도'
                    : '피드백 생성'}
            </button>
          </div>
          {feedbackError !== null ? <p className="error">{feedbackError}</p> : null}
          {feedback === undefined || feedback === null ? (
            <p className="muted">
              {!feedbackQueued
                ? '아직 생성된 피드백이 없습니다.'
                : feedbackSlow
                  ? '아직 처리 중입니다. 완료되면 자동으로 표시되니 다시 요청하지 않아도 됩니다.'
                  : '피드백에 참고할 연습 자료를 찾고 있습니다.'}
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
        <span className="statusBadge">
          {feedback.status === 'grounded'
            ? '연습 자료 참고'
            : feedback.status === 'no_evidence'
              ? '참고할 연습 자료 없음'
              : '피드백 상태를 확인할 수 없음'}
        </span>
      </div>
      <small className="muted">만든 시각: {new Date(feedback.createdAt).toLocaleString()}</small>
      <p>{feedback.body}</p>
      <h4>출처</h4>
      {feedback.citations.length === 0 ? (
        <p className="muted">이번 결과에 연결할 출처가 없습니다.</p>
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

function activeRequestStart(request: FeedbackRequestResponse | null | undefined): number | null {
  switch (request?.status) {
    case 'queued':
      return Date.parse(request.createdAt);
    case 'retrying':
      return Date.parse(request.updatedAt);
    default:
      return null;
  }
}

function hasObservedRequest(
  submission: FeedbackRequest | undefined,
  request: FeedbackRequestResponse | null | undefined,
): boolean {
  return (
    submission !== undefined &&
    request !== undefined &&
    request !== null &&
    (request.id === submission.acceptedRequestId ||
      (submission.previousRequestId !== undefined && request.id !== submission.previousRequestId))
  );
}

function feedbackFailureMessage(reason: string | null): string {
  switch (reason) {
    case 'model_not_found':
      return '피드백 생성 모델을 찾을 수 없습니다.';
    case 'invalid_response':
      return '피드백 모델의 응답을 처리할 수 없습니다.';
    case 'max_retries_exceeded':
      return '여러 번 시도했지만 피드백을 생성하지 못했습니다.';
    case 'enqueue_failed':
      return '피드백 생성 요청을 등록하지 못했습니다.';
    default:
      return '피드백 생성에 실패했습니다.';
  }
}
