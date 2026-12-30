import { apiFetch } from './api';
import type {
  FeedbackQueuedResponse,
  FeedbackRequestResponse,
  FeedbackResponse,
  SessionResponse,
  UploadUrlResponse,
} from './types';

const ACTIVE_SESSION_STATUSES = new Set(['pending', 'uploaded', 'processing']);
const PENDING_UPLOAD_WINDOW_MS = 60 * 60 * 1_000;
export const MAX_AUDIO_UPLOAD_BYTES = 50 * 1024 * 1024;

/**
 * `File.type` is empty on browser/OS combinations without a MIME mapping for
 * the container (`.m4a`, `.flac`, `.opus` on Safari and some Windows Chrome
 * setups), even though `accept="audio/*"` allowed the pick. Derive the type
 * from the extension instead of rejecting a recording the server would accept.
 */
const EXTENSION_CONTENT_TYPES: Record<string, string> = {
  aac: 'audio/aac',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  oga: 'audio/ogg',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
  wav: 'audio/wav',
  weba: 'audio/webm',
  webm: 'audio/webm',
};

export function shouldPollSessions(
  sessions: SessionResponse[] | undefined,
  now = Date.now(),
): boolean {
  return (
    sessions?.some(
      (session) => ACTIVE_SESSION_STATUSES.has(session.status) && !isExpiredUpload(session, now),
    ) ?? false
  );
}

export function isExpiredUpload(session: SessionResponse, now: number): boolean {
  return (
    session.status === 'pending' && now - Date.parse(session.createdAt) >= PENDING_UPLOAD_WINDOW_MS
  );
}

export function resolveAudioContentType(file: File): string | null {
  const declared = file.type.trim().toLowerCase();
  if (declared.startsWith('audio/')) {
    return declared;
  }
  if (declared !== '') {
    return null;
  }

  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  return EXTENSION_CONTENT_TYPES[extension] ?? null;
}

export async function uploadAudioFile(
  file: File,
  metadata: { memo?: string; songTitle?: string } = {},
): Promise<SessionResponse> {
  const contentType = resolveAudioContentType(file);
  if (contentType === null) {
    throw new Error('오디오 파일만 업로드할 수 있습니다.');
  }
  if (file.size === 0) {
    throw new Error('비어 있는 파일입니다. 재생 가능한 녹음 파일을 올려 주세요.');
  }
  if (file.size > MAX_AUDIO_UPLOAD_BYTES) {
    throw new Error('음원 파일은 50 MiB 이하여야 합니다.');
  }
  if (Array.from(metadata.songTitle?.trim() ?? '').length > 100) {
    throw new Error('곡 이름은 100자까지 입력할 수 있습니다.');
  }
  if (Array.from(metadata.memo?.trim() ?? '').length > 200) {
    throw new Error('한 줄 메모는 200자까지 입력할 수 있습니다.');
  }

  const upload = await apiFetch<UploadUrlResponse>('/v1/sessions/upload-url', {
    body: JSON.stringify({
      contentType,
      filename: file.name,
      memo: metadata.memo,
      songTitle: metadata.songTitle,
    }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });
  // The byte ceiling is part of the V4 signature, so it has to be the value the
  // server signed with; echoing a stale local constant fails with
  // SignatureDoesNotMatch the moment an operator changes the server limit.
  const maxBytes = upload.maxBytes;
  if (file.size > maxBytes) {
    throw new Error(`음원 파일은 ${Math.floor(maxBytes / (1024 * 1024))} MiB 이하여야 합니다.`);
  }

  const uploadResponse = await fetch(upload.uploadUrl, {
    body: file,
    headers: {
      'content-type': contentType,
      'x-goog-content-length-range': `1,${maxBytes}`,
      'x-goog-if-generation-match': '0',
    },
    method: 'PUT',
  });

  if (!uploadResponse.ok) {
    throw new Error(`음원 업로드에 실패했습니다. (${uploadResponse.status})`);
  }

  return apiFetch<SessionResponse>('/v1/sessions', {
    body: JSON.stringify({ sessionId: upload.sessionId }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });
}

export function getFeedback(sessionId: string): Promise<FeedbackResponse | null> {
  return apiFetch<FeedbackResponse | null>(`/v1/sessions/${sessionId}/feedback`);
}

export function getFeedbackRequest(sessionId: string): Promise<FeedbackRequestResponse | null> {
  return apiFetch<FeedbackRequestResponse | null>(`/v1/sessions/${sessionId}/feedback/request`);
}

/**
 * `force` has to be true to regenerate: the RAG pipeline returns the cached
 * grounded feedback whenever the session's flags hash is unchanged, so a
 * non-forced request writes nothing and the user sees the same body again.
 */
export function enqueueFeedback(sessionId: string, force = false): Promise<FeedbackQueuedResponse> {
  return apiFetch<FeedbackQueuedResponse>(`/v1/sessions/${sessionId}/feedback`, {
    body: JSON.stringify({ force }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });
}
