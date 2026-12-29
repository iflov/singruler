import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';

import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { toIsoString } from '../common/utils/date.util';
import { STORAGE, type StoragePort } from '../storage/storage.port';
import { CreateUploadUrlDto } from './dto/create-upload-url.dto';
import { ListSessionsQueryDto } from './dto/list-sessions-query.dto';
import { Session } from './entities/session.entity';
import { SessionMetric } from './entities/session-metric.entity';
import { WeaknessFlag } from './entities/weakness-flag.entity';
import { SessionRepository } from './repository/session.repository';

export interface UploadUrlResponse {
  expiresAt: string;
  /**
   * The byte ceiling baked into the signed URL's x-goog-content-length-range
   * extension header. The client must echo the same value or GCS rejects the
   * upload with SignatureDoesNotMatch.
   */
  maxBytes: number;
  objectKey: string;
  sessionId: string;
  uploadUrl: string;
}

export interface SessionMetricResponse {
  analyzerVersion: string | null;
  createdAt: string;
  durationS: number | null;
  dynamicRangeSt: number | null;
  f0MaxHz: number | null;
  f0MinHz: number | null;
  id: string;
  longestSustainS: number | null;
  pitchStabilityCents: number | null;
  voicedFrameCount: number | null;
  voicedRatio: number | null;
}

export interface WeaknessFlagResponse {
  createdAt: string;
  evidence: Record<string, unknown>;
  id: string;
  severity: string;
  tag: string;
}

export interface SessionResponse {
  contentType: string | null;
  createdAt: string;
  failureReason: string | null;
  id: string;
  memo: string | null;
  metric: SessionMetricResponse | null;
  objectKey: string;
  originalFilename: string | null;
  songTitle: string | null;
  status: Session['status'];
  updatedAt: string;
  weaknessFlags: WeaknessFlagResponse[];
}

export interface SessionPageResponse {
  items: SessionResponse[];
  nextCursor: string | null;
}

@Injectable()
export class SessionsService {
  private readonly maxAudioUploadBytes: number;

  constructor(
    private readonly sessions: SessionRepository,
    @Inject(STORAGE) private readonly storage: StoragePort,
    configService: ConfigService,
  ) {
    this.maxAudioUploadBytes =
      configService.get<number>('MAX_AUDIO_UPLOAD_BYTES') ?? 50 * 1024 * 1024;
  }

  async createPending(userId: string, dto: CreateUploadUrlDto): Promise<UploadUrlResponse> {
    const sessionId = randomUUID();
    const objectKey = this.storage.buildObjectKey(userId, sessionId, extname(dto.filename));
    const session = this.sessions.createPending({
      contentType: dto.contentType,
      id: sessionId,
      memo: dto.memo ?? null,
      objectKey,
      originalFilename: dto.filename,
      songTitle: dto.songTitle ?? null,
      userId,
    });

    await this.sessions.save(session);

    const signedUrl = await this.storage.createUploadUrl({
      contentType: dto.contentType,
      objectKey,
    });

    return {
      expiresAt: toIsoString(signedUrl.expiresAt),
      maxBytes: signedUrl.maxBytes,
      objectKey,
      sessionId,
      uploadUrl: signedUrl.url,
    };
  }

  async confirmUploaded(userId: string, sessionId: string): Promise<SessionResponse> {
    const session = await this.getOwnedOrThrow(userId, sessionId);

    if (session.status !== 'pending') {
      return this.toSessionResponse(session);
    }

    const metadata = await this.storage.getObjectMetadata(session.objectKey);
    if (metadata === null) {
      throw new BadRequestException('Uploaded audio object was not found');
    }
    if (metadata.contentLength <= 0 || metadata.contentLength > this.maxAudioUploadBytes) {
      throw new BadRequestException('Uploaded audio object size is not allowed');
    }
    if (metadata.contentType !== session.contentType) {
      throw new BadRequestException('Uploaded audio content type does not match the session');
    }

    const saved = await this.sessions.markUploadedWithAnalysisOutbox(session);

    return this.toSessionResponse(saved);
  }

  async getOwnedSession(userId: string, sessionId: string): Promise<SessionResponse> {
    const session = await this.getOwnedOrThrow(userId, sessionId);
    return this.toSessionResponse(session);
  }

  async listOwnedPage(userId: string, query: ListSessionsQueryDto): Promise<SessionPageResponse> {
    const cursor = query.cursor === undefined ? null : this.decodeCursor(query.cursor);
    const sessions = await this.sessions.findOwnedPageWithRelations(
      userId,
      query.limit + 1,
      cursor,
    );
    const hasNextPage = sessions.length > query.limit;
    const page = sessions.slice(0, query.limit);
    const last = page.at(-1);

    return {
      items: page.map((session) => this.toSessionResponse(session)),
      // createdAt is carried for validation and debuggability only; the
      // repository resolves the ordering boundary from the id in SQL so the
      // millisecond-truncated Date here cannot skip rows.
      nextCursor:
        hasNextPage && last !== undefined
          ? Buffer.from(
              JSON.stringify({ createdAt: toIsoString(last.createdAt), id: last.id }),
            ).toString('base64url')
          : null,
    };
  }

  private async getOwnedOrThrow(userId: string, sessionId: string): Promise<Session> {
    const session = await this.sessions.findOwnedByIdWithRelations(userId, sessionId);

    if (session === null) {
      throw new NotFoundException('Session not found');
    }

    return session;
  }

  private decodeCursor(cursor: string): { createdAt: Date; id: string } {
    try {
      const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
      if (typeof value !== 'object' || value === null) {
        throw new Error('cursor is not an object');
      }
      const { createdAt, id } = value as { createdAt?: unknown; id?: unknown };
      const date = typeof createdAt === 'string' ? new Date(createdAt) : new Date(Number.NaN);
      if (
        Number.isNaN(date.getTime()) ||
        typeof id !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
      ) {
        throw new Error('cursor fields are invalid');
      }
      return { createdAt: date, id };
    } catch {
      throw new BadRequestException('Invalid sessions cursor');
    }
  }

  private toSessionResponse(session: Session): SessionResponse {
    return {
      contentType: session.contentType,
      createdAt: toIsoString(session.createdAt),
      failureReason: session.failureReason,
      id: session.id,
      memo: session.memo,
      metric:
        session.metric === undefined || session.metric === null
          ? null
          : this.toMetricResponse(session.metric),
      objectKey: session.objectKey,
      originalFilename: session.originalFilename,
      songTitle: session.songTitle,
      status: session.status,
      updatedAt: toIsoString(session.updatedAt),
      weaknessFlags: (session.weaknessFlags ?? [])
        .toSorted((left, right) => left.tag.localeCompare(right.tag))
        .map((flag) => this.toFlagResponse(flag)),
    };
  }

  private toMetricResponse(metric: SessionMetric): SessionMetricResponse {
    return {
      analyzerVersion: metric.analyzerVersion,
      createdAt: toIsoString(metric.createdAt),
      durationS: metric.durationS,
      dynamicRangeSt: metric.dynamicRangeSt,
      f0MaxHz: metric.f0MaxHz,
      f0MinHz: metric.f0MinHz,
      id: metric.id,
      longestSustainS: metric.longestSustainS,
      pitchStabilityCents: metric.pitchStabilityCents,
      voicedFrameCount: metric.voicedFrameCount,
      voicedRatio: metric.voicedRatio,
    };
  }

  private toFlagResponse(flag: WeaknessFlag): WeaknessFlagResponse {
    return {
      createdAt: toIsoString(flag.createdAt),
      evidence: flag.evidence,
      id: flag.id,
      severity: flag.severity,
      tag: flag.tag,
    };
  }
}
