import { Storage } from '@google-cloud/storage';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type {
  CreateUploadUrlArgs,
  ObjectMetadata,
  SignedUrlResponse,
  StoragePort,
  UploadUrlSignature,
} from './storage.port';

@Injectable()
export class GcsStorageProvider implements StoragePort {
  private readonly bucketName: string;
  private readonly maxAudioUploadBytes: number;
  private readonly publicEndpoint: string | null;
  private readonly storage: Storage;
  private readonly storageEndpoint: string | null;
  private readonly ttlMs: number;

  constructor(configService: ConfigService) {
    this.bucketName = configService.get<string>('GCS_BUCKET') ?? 'singruler-local';
    this.maxAudioUploadBytes =
      configService.get<number>('MAX_AUDIO_UPLOAD_BYTES') ?? 50 * 1024 * 1024;
    this.storageEndpoint = this.normalizeEndpoint(configService.get<string>('STORAGE_ENDPOINT'));
    this.publicEndpoint = this.normalizeEndpoint(
      configService.get<string>('STORAGE_PUBLIC_ENDPOINT') ??
        configService.get<string>('STORAGE_ENDPOINT'),
    );
    this.ttlMs = (configService.get<number>('SIGNED_URL_TTL_SEC') ?? 900) * 1_000;

    this.storage = new Storage({
      apiEndpoint: this.storageEndpoint ?? undefined,
      projectId: configService.get<string>('GCS_PROJECT_ID') ?? undefined,
    });
  }

  buildObjectKey(userId: string, sessionId: string, ext: string): string {
    const normalizedExt = this.normalizeExtension(ext);
    return `users/${userId}/sessions/${sessionId}/recording${normalizedExt}`;
  }

  async createUploadUrl(args: CreateUploadUrlArgs): Promise<UploadUrlSignature> {
    const expiresAt = new Date(Date.now() + this.ttlMs);

    if (this.isLocalFakeStorage()) {
      return {
        expiresAt,
        maxBytes: this.maxAudioUploadBytes,
        url: this.buildLocalFakeUrl(args.objectKey, expiresAt),
      };
    }

    const [url] = await this.storage
      .bucket(this.bucketName)
      .file(args.objectKey)
      .getSignedUrl({
        action: 'write',
        contentType: args.contentType,
        expires: expiresAt,
        extensionHeaders: {
          'x-goog-content-length-range': `1,${this.maxAudioUploadBytes}`,
          'x-goog-if-generation-match': '0',
        },
        version: 'v4',
      });

    return { expiresAt, maxBytes: this.maxAudioUploadBytes, url };
  }

  async createDownloadUrl(objectKey: string): Promise<SignedUrlResponse> {
    const expiresAt = new Date(Date.now() + this.ttlMs);

    if (this.isLocalFakeStorage()) {
      return {
        expiresAt,
        url: this.buildLocalFakeUrl(objectKey, expiresAt),
      };
    }

    const [url] = await this.storage.bucket(this.bucketName).file(objectKey).getSignedUrl({
      action: 'read',
      expires: expiresAt,
      version: 'v4',
    });

    return { expiresAt, url };
  }

  async getObjectMetadata(objectKey: string): Promise<ObjectMetadata | null> {
    try {
      const [metadata] = await this.storage.bucket(this.bucketName).file(objectKey).getMetadata();
      const contentLength = Number(metadata.size);
      if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
        throw new Error('Storage returned an invalid object size');
      }
      return {
        contentLength,
        contentType: metadata.contentType ?? null,
      };
    } catch (error) {
      if (this.errorCode(error) === 404) {
        return null;
      }
      throw error;
    }
  }

  private buildLocalFakeUrl(objectKey: string, expiresAt: Date): string {
    const endpoint = this.publicEndpoint ?? this.storageEndpoint;

    if (endpoint === null) {
      throw new Error('STORAGE_ENDPOINT is required for local fake storage URLs');
    }

    const path = `${this.encodePathSegment(this.bucketName)}/${this.encodeObjectKey(objectKey)}`;
    const url = new URL(`${endpoint}/${path}`);
    const signedAt = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
    const expiresInSeconds = Math.ceil((expiresAt.getTime() - Date.now()) / 1_000).toString();

    // fake-gcs-server routes V4-style signed URLs but intentionally does not validate
    // signature query values; production URLs above are signed by @google-cloud/storage.
    url.searchParams.set('X-Goog-Algorithm', 'GOOG4-RSA-SHA256');
    url.searchParams.set(
      'X-Goog-Credential',
      `fake-gcs/${signedAt.slice(0, 8)}/auto/storage/goog4_request`,
    );
    url.searchParams.set('X-Goog-Date', signedAt);
    url.searchParams.set('X-Goog-Expires', expiresInSeconds);
    url.searchParams.set('X-Goog-Signature', 'fake-gcs-signature');
    url.searchParams.set('X-Goog-SignedHeaders', 'host');

    return url.toString();
  }

  private encodeObjectKey(objectKey: string): string {
    return objectKey
      .split('/')
      .map((part) => this.encodePathSegment(part))
      .join('/');
  }

  private encodePathSegment(value: string): string {
    return encodeURIComponent(value);
  }

  private isLocalFakeStorage(): boolean {
    return this.storageEndpoint !== null;
  }

  private normalizeEndpoint(value: string | undefined): string | null {
    if (value === undefined || value.trim() === '') {
      return null;
    }

    return value.replace(/\/+$/, '');
  }

  private normalizeExtension(ext: string): string {
    const trimmed = ext.trim().toLowerCase().replace(/^\.+/, '');

    if (trimmed === '') {
      return '';
    }

    return `.${trimmed.replace(/[^a-z0-9]/g, '')}`;
  }

  private errorCode(error: unknown): number | null {
    if (typeof error !== 'object' || error === null || !('code' in error)) {
      return null;
    }
    const code = (error as { code?: unknown }).code;
    return typeof code === 'number' ? code : null;
  }
}
