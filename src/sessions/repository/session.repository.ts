import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { Session } from '../entities/session.entity';

interface CreatePendingSessionInput {
  contentType: string;
  id: string;
  objectKey: string;
  originalFilename: string;
  userId: string;
}

@Injectable()
export class SessionRepository {
  constructor(
    @InjectRepository(Session)
    private readonly sessions: Repository<Session>,
  ) {}

  createPending(input: CreatePendingSessionInput): Session {
    return this.sessions.create({
      contentType: input.contentType,
      id: input.id,
      objectKey: input.objectKey,
      originalFilename: input.originalFilename,
      status: 'pending',
      userId: input.userId,
    });
  }

  save(session: Session): Promise<Session> {
    return this.sessions.save(session);
  }

  findOwnedByIdWithRelations(userId: string, sessionId: string): Promise<Session | null> {
    return this.sessions.findOne({
      relations: {
        metric: true,
        weaknessFlags: true,
      },
      where: {
        id: sessionId,
        userId,
      },
    });
  }

  findOwnedByUserWithRelations(userId: string): Promise<Session[]> {
    return this.sessions.find({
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
  }
}
