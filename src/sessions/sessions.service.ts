import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';

import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';

import { toIsoString } from '../common/utils/date.util';
import { SessionJobsProducer } from '../infra/queue/session-jobs.producer';
import { STORAGE, type StoragePort } from '../storage/storage.port';
import { CreateUploadUrlDto } from './dto/create-upload-url.dto';
import { Session } from './entities/session.entity';
import { SessionMetric } from './entities/session-metric.entity';

export interface UploadUrlResponse {
  expiresAt: string;
  objectKey: string;
  sessionId: string;
  uploadUrl: string;
}

export interface SessionMetricResponse {
  createdAt: string;
  durationS: number | null;
  id: string;
  voicedRatio: number | null;
}

export interface SessionResponse {
  contentType: string | null;
  createdAt: string;
  id: string;
  metric: SessionMetricResponse | null;
  objectKey: string;
  originalFilename: string | null;
  status: Session['status'];
  updatedAt: string;
}

@Injectable()
export class SessionsService {
  constructor(
    @InjectRepository(Session) private readonly sessions: Repository<Session>,
    private readonly jobsProducer: SessionJobsProducer,
    @Inject(STORAGE) private readonly storage: StoragePort,
  ) {}

  async createPending(userId: string, dto: CreateUploadUrlDto): Promise<UploadUrlResponse> {
    const sessionId = randomUUID();
    const objectKey = this.storage.buildObjectKey(userId, sessionId, extname(dto.filename));
    const session = this.sessions.create({
      contentType: dto.contentType,
      id: sessionId,
      objectKey,
      originalFilename: dto.filename,
      status: 'pending',
      userId,
    });

    await this.sessions.save(session);

    const signedUrl = await this.storage.createUploadUrl({
      contentType: dto.contentType,
      objectKey,
    });

    return {
      expiresAt: toIsoString(signedUrl.expiresAt),
      objectKey,
      sessionId,
      uploadUrl: signedUrl.url,
    };
  }

  async confirmUploaded(userId: string, sessionId: string): Promise<SessionResponse> {
    const session = await this.getOwnedOrThrow(userId, sessionId);

    if (session.status !== 'pending') {
      throw new BadRequestException('Session is not awaiting upload confirmation');
    }

    session.status = 'uploaded';
    const saved = await this.sessions.save(session);

    await this.jobsProducer.enqueueAnalysis({
      objectKey: saved.objectKey,
      sessionId: saved.id,
      userId: saved.userId,
    });

    return this.toSessionResponse(saved);
  }

  async getOwnedSession(userId: string, sessionId: string): Promise<SessionResponse> {
    const session = await this.getOwnedOrThrow(userId, sessionId);
    return this.toSessionResponse(session);
  }

  private async getOwnedOrThrow(userId: string, sessionId: string): Promise<Session> {
    const session = await this.sessions.findOne({
      relations: {
        metric: true,
      },
      where: {
        id: sessionId,
        userId,
      },
    });

    if (session === null) {
      throw new NotFoundException('Session not found');
    }

    return session;
  }

  private toSessionResponse(session: Session): SessionResponse {
    return {
      contentType: session.contentType,
      createdAt: toIsoString(session.createdAt),
      id: session.id,
      metric:
        session.metric === undefined || session.metric === null
          ? null
          : this.toMetricResponse(session.metric),
      objectKey: session.objectKey,
      originalFilename: session.originalFilename,
      status: session.status,
      updatedAt: toIsoString(session.updatedAt),
    };
  }

  private toMetricResponse(metric: SessionMetric): SessionMetricResponse {
    return {
      createdAt: toIsoString(metric.createdAt),
      durationS: metric.durationS,
      id: metric.id,
      voicedRatio: metric.voicedRatio,
    };
  }
}
