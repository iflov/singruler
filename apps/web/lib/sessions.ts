import { apiFetch } from './api';
import type {
  FeedbackQueuedResponse,
  FeedbackResponse,
  SessionResponse,
  UploadUrlResponse,
} from './types';

const ACTIVE_SESSION_STATUSES = new Set(['pending', 'uploaded', 'processing']);
export const MAX_AUDIO_UPLOAD_BYTES = 50 * 1024 * 1024;

export function shouldPollSessions(sessions: SessionResponse[] | undefined): boolean {
  return sessions?.some((session) => ACTIVE_SESSION_STATUSES.has(session.status)) ?? false;
}

export async function uploadAudioFile(file: File): Promise<SessionResponse> {
  const contentType = file.type.trim();
  if (!contentType.startsWith('audio/')) {
    throw new Error('오디오 파일만 업로드할 수 있습니다.');
  }
  if (file.size <= 0 || file.size > MAX_AUDIO_UPLOAD_BYTES) {
    throw new Error('음원 파일은 50 MiB 이하여야 합니다.');
  }

  const upload = await apiFetch<UploadUrlResponse>('/v1/sessions/upload-url', {
    body: JSON.stringify({ contentType, filename: file.name }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });
  const uploadResponse = await fetch(upload.uploadUrl, {
    body: file,
    headers: {
      'content-type': contentType,
      'x-goog-content-length-range': `1,${MAX_AUDIO_UPLOAD_BYTES}`,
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

export function enqueueFeedback(sessionId: string): Promise<FeedbackQueuedResponse> {
  return apiFetch<FeedbackQueuedResponse>(`/v1/sessions/${sessionId}/feedback`, {
    body: JSON.stringify({ force: false }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });
}
