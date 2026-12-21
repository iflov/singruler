export const STORAGE = Symbol('STORAGE');

export interface CreateUploadUrlArgs {
  contentType: string;
  objectKey: string;
}

export interface SignedUrlResponse {
  expiresAt: Date;
  url: string;
}

export interface UploadUrlSignature extends SignedUrlResponse {
  /**
   * Byte ceiling baked into the signed x-goog-content-length-range extension
   * header. It is returned by the provider that signed the URL so the caller
   * cannot echo a stale limit and trigger SignatureDoesNotMatch.
   */
  maxBytes: number;
}

export interface ObjectMetadata {
  contentLength: number;
  contentType: string | null;
}

export interface StoragePort {
  buildObjectKey(userId: string, sessionId: string, ext: string): string;
  createDownloadUrl(objectKey: string): Promise<SignedUrlResponse>;
  createUploadUrl(args: CreateUploadUrlArgs): Promise<UploadUrlSignature>;
  getObjectMetadata(objectKey: string): Promise<ObjectMetadata | null>;
}
