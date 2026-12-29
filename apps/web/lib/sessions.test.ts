import { afterEach, describe, expect, it, vi } from 'vitest';

import { enqueueFeedback, shouldPollSessions, uploadAudioFile } from './sessions';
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
    failureReason: null,
    id: 'session-1',
    memo: null,
    metric: null,
    objectKey: 'users/u1/sessions/session-1/recording.wav',
    originalFilename: 'voice.wav',
    songTitle: null,
    status,
    updatedAt: '2026-01-01T00:00:00.000Z',
    weaknessFlags: [],
  };
}

describe('session flow helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    delete process.env.NEXT_PUBLIC_API_BASE_URL;
  });

  it('polls while analysis is active and stops at terminal states', () => {
    expect(shouldPollSessions([session('uploaded')])).toBe(true);
    expect(shouldPollSessions([session('processing')])).toBe(true);
    expect(shouldPollSessions([session('analyzed')])).toBe(false);
    expect(shouldPollSessions([session('failed')])).toBe(false);
  });

  it('stops polling once only hour-old pending uploads remain', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:59:59.999Z'));
    expect(shouldPollSessions([session('pending')])).toBe(true);
    vi.setSystemTime(new Date('2026-01-01T01:00:00.000Z'));
    expect(shouldPollSessions([session('pending')])).toBe(false);
    expect(shouldPollSessions([session('pending'), session('uploaded')])).toBe(true);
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
              maxBytes: 52_428_800,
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

  it('accepts a recording whose browser MIME type is empty and echoes the signed byte ceiling', async () => {
    process.env.NEXT_PUBLIC_API_BASE_URL = 'https://api.example.com';
    const confirmed = { ...session('uploaded'), id: 'session-m4a' };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          code: 201,
          data: {
            expiresAt: '2026-01-01T00:10:00.000Z',
            // An operator-tuned server limit; the client must not echo its own.
            maxBytes: 12_345_678,
            objectKey: 'users/u1/sessions/session-m4a/recording.m4a',
            sessionId: 'session-m4a',
            uploadUrl: 'https://storage.example.com/signed',
          },
          message: 'ok',
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(jsonResponse({ code: 200, data: confirmed, message: 'ok' }));
    vi.stubGlobal('fetch', fetchMock);

    // Safari and some Windows Chrome setups leave File.type empty for .m4a.
    await expect(uploadAudioFile(new File(['a'], 'voice.m4a', { type: '' }))).resolves.toEqual(
      confirmed,
    );
    expect(String(fetchMock.mock.calls[0]?.[1]?.body)).toContain('audio/mp4');
    expect(fetchMock.mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({
        headers: {
          'content-type': 'audio/mp4',
          'x-goog-content-length-range': '1,12345678',
          'x-goog-if-generation-match': '0',
        },
        method: 'PUT',
      }),
    );
  });

  it('rejects non-audio files before requesting a signed URL', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      uploadAudioFile(new File(['text'], 'notes.txt', { type: 'text/plain' })),
    ).rejects.toThrow('오디오 파일만');
    await expect(uploadAudioFile(new File(['text'], 'notes.txt', { type: '' }))).rejects.toThrow(
      '오디오 파일만',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends force only when regenerating existing feedback', async () => {
    process.env.NEXT_PUBLIC_API_BASE_URL = 'https://api.example.com';
    const fetchMock = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(jsonResponse({ code: 202, data: { queued: true }, message: 'ok' })),
      );
    vi.stubGlobal('fetch', fetchMock);

    await enqueueFeedback('session-1');
    await enqueueFeedback('session-1', true);

    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ force: false }));
    // Without force the worker returns the cached row for an unchanged flags hash.
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBe(JSON.stringify({ force: true }));
  });

  it('rejects empty and oversized audio before requesting a signed URL', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(uploadAudioFile(new File([], 'empty.wav', { type: 'audio/wav' }))).rejects.toThrow(
      '비어 있는 파일',
    );
    const oversized = new File([new Uint8Array(50 * 1024 * 1024 + 1)], 'large.wav', {
      type: 'audio/wav',
    });
    await expect(uploadAudioFile(oversized)).rejects.toThrow('50 MiB');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
