export const STORAGE = Symbol('STORAGE');

export interface CreateUploadUrlArgs {
  contentType: string;
  objectKey: string;
}

export interface SignedUrlResponse {
  expiresAt: Date;
  url: string;
}

export interface ObjectMetadata {
  contentLength: number;
  contentType: string | null;
}

export interface StoragePort {
  buildObjectKey(userId: string, sessionId: string, ext: string): string;
  createDownloadUrl(objectKey: string): Promise<SignedUrlResponse>;
  createUploadUrl(args: CreateUploadUrlArgs): Promise<SignedUrlResponse>;
  getObjectMetadata(objectKey: string): Promise<ObjectMetadata | null>;
}
