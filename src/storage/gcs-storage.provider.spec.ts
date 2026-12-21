import type { ConfigService } from '@nestjs/config';

import { GcsStorageProvider } from './gcs-storage.provider';

function createConfig(values: Record<string, unknown>): ConfigService {
  return {
    get: <T>(key: string): T | undefined => values[key] as T | undefined,
  } as ConfigService;
}

describe('GcsStorageProvider', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('builds owner-scoped keys and sanitizes untrusted extensions', () => {
    const provider = new GcsStorageProvider(createConfig({}));

    expect(provider.buildObjectKey('user-1', 'session-1', '.WAV')).toBe(
      'users/user-1/sessions/session-1/recording.wav',
    );
    expect(provider.buildObjectKey('user-1', 'session-1', '...m4a/../../exe')).toBe(
      'users/user-1/sessions/session-1/recording.m4aexe',
    );
    expect(provider.buildObjectKey('user-1', 'session-1', '...')).toBe(
      'users/user-1/sessions/session-1/recording',
    );
  });

  it('creates encoded fake-storage V4 URLs using the public endpoint and configured TTL', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-07-01T00:00:00.000Z'));
    const provider = new GcsStorageProvider(
      createConfig({
        GCS_BUCKET: 'bucket name',
        SIGNED_URL_TTL_SEC: 120,
        STORAGE_ENDPOINT: 'http://fake-gcs:4443///',
        STORAGE_PUBLIC_ENDPOINT: 'http://localhost:4443/',
      }),
    );

    const result = await provider.createUploadUrl({
      contentType: 'audio/wav',
      objectKey: 'users/user 1/sessions/세션/recording.wav',
    });
    const url = new URL(result.url);

    expect(result.expiresAt.toISOString()).toBe('2026-07-01T00:02:00.000Z');
    expect(url.origin).toBe('http://localhost:4443');
    expect(url.pathname).toBe(
      '/bucket%20name/users/user%201/sessions/%EC%84%B8%EC%85%98/recording.wav',
    );
    expect(url.searchParams.get('X-Goog-Algorithm')).toBe('GOOG4-RSA-SHA256');
    expect(url.searchParams.get('X-Goog-Expires')).toBe('120');
    expect(url.searchParams.get('X-Goog-SignedHeaders')).toBe('host');
  });

  it('reports the same byte ceiling it signed into the extension header', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-07-01T00:00:00.000Z'));
    const provider = new GcsStorageProvider(
      createConfig({ GCS_BUCKET: 'prod-bucket', MAX_AUDIO_UPLOAD_BYTES: 12_345 }),
    );
    const getSignedUrl = jest.fn().mockResolvedValue(['https://storage.test/signed']);
    const storage = Reflect.get(provider, 'storage') as {
      bucket: (name: string) => {
        file: (key: string) => { getSignedUrl: typeof getSignedUrl };
      };
    };
    jest.spyOn(storage, 'bucket').mockReturnValue({
      file: jest.fn().mockReturnValue({ getSignedUrl }),
    });

    const result = await provider.createUploadUrl({
      contentType: 'audio/webm',
      objectKey: 'key.webm',
    });

    // The client echoes maxBytes back as x-goog-content-length-range; a value
    // that differs from the signed one fails with SignatureDoesNotMatch.
    expect(result.maxBytes).toBe(12_345);
    expect(getSignedUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        extensionHeaders: expect.objectContaining({
          'x-goog-content-length-range': `1,${result.maxBytes}`,
        }),
      }),
    );
  });

  it('uses production V4 signing arguments when no fake-storage endpoint is configured', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-07-01T00:00:00.000Z'));
    const provider = new GcsStorageProvider(
      createConfig({ GCS_BUCKET: 'prod-bucket', SIGNED_URL_TTL_SEC: 900 }),
    );
    const getSignedUrl = jest.fn().mockResolvedValue(['https://storage.test/signed']);
    const storage = Reflect.get(provider, 'storage') as {
      bucket: (name: string) => {
        file: (key: string) => { getSignedUrl: typeof getSignedUrl };
      };
    };
    jest.spyOn(storage, 'bucket').mockReturnValue({
      file: jest.fn().mockReturnValue({ getSignedUrl }),
    });

    await expect(
      provider.createUploadUrl({ contentType: 'audio/webm', objectKey: 'key.webm' }),
    ).resolves.toEqual({
      expiresAt: new Date('2026-07-01T00:15:00.000Z'),
      maxBytes: 52_428_800,
      url: 'https://storage.test/signed',
    });
    expect(storage.bucket).toHaveBeenCalledWith('prod-bucket');
    expect(getSignedUrl).toHaveBeenCalledWith({
      action: 'write',
      contentType: 'audio/webm',
      expires: new Date('2026-07-01T00:15:00.000Z'),
      extensionHeaders: {
        'x-goog-content-length-range': '1,52428800',
        'x-goog-if-generation-match': '0',
      },
      version: 'v4',
    });
  });

  it('reads object metadata and maps storage 404 to a missing object', async () => {
    const provider = new GcsStorageProvider(createConfig({ GCS_BUCKET: 'prod-bucket' }));
    const getMetadata = jest
      .fn()
      .mockResolvedValueOnce([{ contentType: 'audio/wav', size: '1024' }])
      .mockRejectedValueOnce({ code: 404 });
    const storage = Reflect.get(provider, 'storage') as {
      bucket: (name: string) => {
        file: (key: string) => { getMetadata: typeof getMetadata };
      };
    };
    jest.spyOn(storage, 'bucket').mockReturnValue({
      file: jest.fn().mockReturnValue({ getMetadata }),
    });

    await expect(provider.getObjectMetadata('recording.wav')).resolves.toEqual({
      contentLength: 1024,
      contentType: 'audio/wav',
    });
    await expect(provider.getObjectMetadata('missing.wav')).resolves.toBeNull();
  });

  it('uses read-only V4 signing for production downloads', async () => {
    const provider = new GcsStorageProvider(createConfig({ GCS_BUCKET: 'prod-bucket' }));
    const getSignedUrl = jest.fn().mockResolvedValue(['https://storage.test/download']);
    const storage = Reflect.get(provider, 'storage') as {
      bucket: (name: string) => {
        file: (key: string) => { getSignedUrl: typeof getSignedUrl };
      };
    };
    jest.spyOn(storage, 'bucket').mockReturnValue({
      file: jest.fn().mockReturnValue({ getSignedUrl }),
    });

    const result = await provider.createDownloadUrl('users/user-1/recording.wav');

    expect(result.url).toBe('https://storage.test/download');
    expect(getSignedUrl).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'read', version: 'v4' }),
    );
    expect(getSignedUrl.mock.calls[0]?.[0]).not.toHaveProperty('contentType');
  });
});
