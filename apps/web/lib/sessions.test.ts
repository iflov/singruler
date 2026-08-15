import { afterEach, describe, expect, it, vi } from 'vitest';

import { shouldPollSessions, uploadAudioFile } from './sessions';
import type { SessionResponse } from './types';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
    status,
  });
}

function session(status: string): SessionResponse {
  return {
    contentType: 'audio/wav',
    createdAt: '2026-01-01T00:00:00.000Z',
    id: 'session-1',
    metric: null,
    objectKey: 'users/u1/sessions/session-1/recording.wav',
    originalFilename: 'voice.wav',
    status,
    updatedAt: '2026-01-01T00:00:00.000Z',
    weaknessFlags: [],
  };
}

describe('session flow helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.NEXT_PUBLIC_API_BASE_URL;
  });

  it('polls while analysis is active and stops at terminal states', () => {
    expect(shouldPollSessions([session('uploaded')])).toBe(true);
    expect(shouldPollSessions([session('processing')])).toBe(true);
    expect(shouldPollSessions([session('analyzed')])).toBe(false);
    expect(shouldPollSessions([session('failed')])).toBe(false);
  });

  it('creates a signed URL, uploads the file, and confirms the session', async () => {
    process.env.NEXT_PUBLIC_API_BASE_URL = 'https://api.example.com';
    const confirmed = { ...session('uploaded'), id: 'session-uploaded' };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            code: 201,
            data: {
              expiresAt: '2026-01-01T00:10:00.000Z',
              objectKey: 'users/u1/sessions/session-uploaded/recording.wav',
              sessionId: 'session-uploaded',
              uploadUrl: 'https://storage.example.com/signed',
            },
            message: 'ok',
          },
          201,
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(jsonResponse({ code: 200, data: confirmed, message: 'ok' }));
    vi.stubGlobal('fetch', fetchMock);
    const file = new File(['wave'], 'voice.wav', { type: 'audio/wav' });

    await expect(uploadAudioFile(file)).resolves.toEqual(confirmed);
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      'https://api.example.com/v1/sessions/upload-url',
      'https://storage.example.com/signed',
      'https://api.example.com/v1/sessions',
    ]);
    expect(fetchMock.mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({
        body: file,
        headers: {
          'content-type': 'audio/wav',
          'x-goog-content-length-range': '1,52428800',
          'x-goog-if-generation-match': '0',
        },
        method: 'PUT',
      }),
    );
    expect(fetchMock.mock.calls[2]?.[1]).toEqual(expect.objectContaining({ method: 'POST' }));
  });

  it('rejects non-audio files before requesting a signed URL', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      uploadAudioFile(new File(['text'], 'notes.txt', { type: 'text/plain' })),
    ).rejects.toThrow('오디오 파일만');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects empty and oversized audio before requesting a signed URL', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(uploadAudioFile(new File([], 'empty.wav', { type: 'audio/wav' }))).rejects.toThrow(
      '50 MiB',
    );
    const oversized = new File([new Uint8Array(50 * 1024 * 1024 + 1)], 'large.wav', {
      type: 'audio/wav',
    });
    await expect(uploadAudioFile(oversized)).rejects.toThrow('50 MiB');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
