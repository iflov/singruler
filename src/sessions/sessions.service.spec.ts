import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import type { StoragePort } from '../storage/storage.port';
import type { Session } from './entities/session.entity';
import type { SessionRepository } from './repository/session.repository';
import { SessionsService } from './sessions.service';

const CREATED_AT = new Date('2026-07-01T01:02:03.000Z');
const UPDATED_AT = new Date('2026-07-01T04:05:06.000Z');

function createSession(overrides: Partial<Session> = {}): Session {
  return {
    contentType: 'audio/wav',
    createdAt: CREATED_AT,
    failureReason: null,
    id: 'session-1',
    memo: null,
    objectKey: 'users/user-1/sessions/session-1/recording.wav',
    originalFilename: 'recording.wav',
    songTitle: null,
    status: 'pending',
    updatedAt: UPDATED_AT,
    userId: 'user-1',
    ...overrides,
  };
}

function createHarness() {
  const repository = {
    createPending: jest.fn((input: Partial<Session>) => createSession(input)),
    findOwnedByIdWithRelations: jest.fn<Promise<Session | null>, [string, string]>(),
    findOwnedPageWithRelations: jest.fn<Promise<Session[]>, [string, number, unknown]>(),
    markUploadedWithAnalysisOutbox: jest.fn((session: Session) =>
      Promise.resolve({ ...session, status: 'uploaded' as const }),
    ),
    save: jest.fn((session: Session) => Promise.resolve(session)),
  };
  const storage = {
    buildObjectKey: jest.fn(
      (userId: string, sessionId: string, ext: string) =>
        `users/${userId}/sessions/${sessionId}/recording${ext}`,
    ),
    createDownloadUrl: jest.fn(),
    createUploadUrl: jest.fn().mockResolvedValue({
      expiresAt: new Date('2026-07-01T01:17:03.000Z'),
      url: 'http://storage.test/upload',
    }),
    getObjectMetadata: jest.fn().mockResolvedValue({
      contentLength: 1_024,
      contentType: 'audio/wav',
    }),
  };
  const config = {
    get: jest.fn().mockReturnValue(50 * 1024 * 1024),
  } as unknown as ConfigService;
  const service = new SessionsService(
    repository as unknown as SessionRepository,
    storage as unknown as StoragePort,
    config,
  );

  return { repository, service, storage };
}

describe('SessionsService', () => {
  it('creates a pending owned session before returning a signed upload URL', async () => {
    const { repository, service, storage } = createHarness();

    const result = await service.createPending('user-1', {
      contentType: 'audio/wav',
      filename: 'Voice.Take.WAV',
    });

    expect(storage.buildObjectKey).toHaveBeenCalledWith('user-1', expect.any(String), '.WAV');
    expect(repository.createPending).toHaveBeenCalledWith({
      contentType: 'audio/wav',
      id: result.sessionId,
      memo: null,
      objectKey: `users/user-1/sessions/${result.sessionId}/recording.WAV`,
      originalFilename: 'Voice.Take.WAV',
      songTitle: null,
      userId: 'user-1',
    });
    expect(repository.save).toHaveBeenCalledTimes(1);
    expect(storage.createUploadUrl).toHaveBeenCalledWith({
      contentType: 'audio/wav',
      objectKey: `users/user-1/sessions/${result.sessionId}/recording.WAV`,
    });
    expect(result).toEqual({
      expiresAt: '2026-07-01T01:17:03.000Z',
      objectKey: `users/user-1/sessions/${result.sessionId}/recording.WAV`,
      sessionId: result.sessionId,
      uploadUrl: 'http://storage.test/upload',
    });
  });

  it('rejects a missing or foreign session without enqueueing analysis', async () => {
    const { repository, service } = createHarness();
    repository.findOwnedByIdWithRelations.mockResolvedValue(null);

    await expect(service.confirmUploaded('user-1', 'foreign-session')).rejects.toThrow(
      NotFoundException,
    );
    expect(repository.save).not.toHaveBeenCalled();
    expect(repository.markUploadedWithAnalysisOutbox).not.toHaveBeenCalled();
  });

  it('treats repeated upload confirmation as idempotent without another outbox event', async () => {
    const { repository, service } = createHarness();
    repository.findOwnedByIdWithRelations.mockResolvedValue(createSession({ status: 'uploaded' }));

    await expect(service.confirmUploaded('user-1', 'session-1')).resolves.toEqual(
      expect.objectContaining({ status: 'uploaded' }),
    );
    expect(repository.save).not.toHaveBeenCalled();
    expect(repository.markUploadedWithAnalysisOutbox).not.toHaveBeenCalled();
  });

  it('atomically marks an owned session uploaded and records its analysis outbox event', async () => {
    const { repository, service } = createHarness();
    const session = createSession();
    repository.findOwnedByIdWithRelations.mockResolvedValue(session);

    const result = await service.confirmUploaded('user-1', 'session-1');

    expect(repository.markUploadedWithAnalysisOutbox).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'pending' }),
    );
    expect(result.status).toBe('uploaded');
  });

  it('rejects a missing or oversized object before creating an outbox event', async () => {
    const { repository, service, storage } = createHarness();
    repository.findOwnedByIdWithRelations.mockResolvedValue(createSession());
    storage.getObjectMetadata.mockResolvedValueOnce(null);

    await expect(service.confirmUploaded('user-1', 'session-1')).rejects.toThrow(
      BadRequestException,
    );
    storage.getObjectMetadata.mockResolvedValueOnce({
      contentLength: 50 * 1024 * 1024 + 1,
      contentType: 'audio/wav',
    });
    await expect(service.confirmUploaded('user-1', 'session-1')).rejects.toThrow(
      BadRequestException,
    );
    expect(repository.markUploadedWithAnalysisOutbox).not.toHaveBeenCalled();
  });

  it('serializes metrics and deterministically sorts weakness flags', async () => {
    const { repository, service } = createHarness();
    repository.findOwnedPageWithRelations.mockResolvedValue([
      createSession({
        metric: {
          analyzerVersion: 'pyin-v1',
          createdAt: CREATED_AT,
          durationS: 12.5,
          dynamicRangeSt: 8.2,
          f0MaxHz: 440,
          f0MinHz: 110,
          id: 'metric-1',
          longestSustainS: 3.2,
          pitchStabilityCents: 18,
          sessionId: 'session-1',
          voicedFrameCount: 100,
          voicedRatio: 0.8,
        },
        weaknessFlags: [
          {
            createdAt: UPDATED_AT,
            evidence: { value: 18 },
            id: 'flag-z',
            sessionId: 'session-1',
            severity: 'warning',
            tag: 'z-tag',
          },
          {
            createdAt: CREATED_AT,
            evidence: { value: 0.2 },
            id: 'flag-a',
            sessionId: 'session-1',
            severity: 'critical',
            tag: 'a-tag',
          },
        ],
      }),
    ]);

    const result = await service.listOwnedPage('user-1', { limit: 20 });

    expect(repository.findOwnedPageWithRelations).toHaveBeenCalledWith('user-1', 21, null);
    expect(result.items[0]?.metric).toEqual(
      expect.objectContaining({
        analyzerVersion: 'pyin-v1',
        createdAt: CREATED_AT.toISOString(),
        dynamicRangeSt: 8.2,
      }),
    );
    expect(result.items[0]?.weaknessFlags.map((flag) => flag.tag)).toEqual(['a-tag', 'z-tag']);
    expect(result.nextCursor).toBeNull();
  });
});
