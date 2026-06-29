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
import { WeaknessFlag } from './entities/weakness-flag.entity';

export interface UploadUrlResponse {
  expiresAt: string;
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
  id: string;
  metric: SessionMetricResponse | null;
  objectKey: string;
  originalFilename: string | null;
  status: Session['status'];
  updatedAt: string;
  weaknessFlags: WeaknessFlagResponse[];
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

  async listOwned(userId: string): Promise<SessionResponse[]> {
    const sessions = await this.sessions.find({
      order: {
        createdAt: 'DESC',
      },
      relations: {
        metric: true,
        weaknessFlags: true,
      },
      where: {
        userId,
      },
    });

    return sessions.map((session) => this.toSessionResponse(session));
  }

  private async getOwnedOrThrow(userId: string, sessionId: string): Promise<Session> {
    const session = await this.sessions.findOne({
      relations: {
        metric: true,
        weaknessFlags: true,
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
