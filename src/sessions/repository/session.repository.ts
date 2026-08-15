import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { OutboxEvent } from '../../infra/outbox/entities/outbox-event.entity';
import { Session } from '../entities/session.entity';

interface CreatePendingSessionInput {
  contentType: string;
  id: string;
  objectKey: string;
  originalFilename: string;
  userId: string;
}

export interface SessionPageCursor {
  createdAt: Date;
  id: string;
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

  markUploadedWithAnalysisOutbox(session: Session): Promise<Session> {
    return this.sessions.manager.transaction(async (manager) => {
      const locked = await manager.findOneOrFail(Session, {
        lock: { mode: 'pessimistic_write' },
        where: { id: session.id, userId: session.userId },
      });
      if (locked.status !== 'pending') {
        return locked;
      }
      locked.status = 'uploaded';
      const saved = await manager.save(Session, locked);
      const event = manager.create(OutboxEvent, {
        aggregateId: saved.id,
        attemptCount: 0,
        availableAt: new Date(),
        dispatchedAt: null,
        eventType: 'analysis.requested',
        lastError: null,
        payload: {
          objectKey: saved.objectKey,
          sessionId: saved.id,
          userId: saved.userId,
        },
      });
      await manager.save(OutboxEvent, event);
      return saved;
    });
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

  findOwnedPageWithRelations(
    userId: string,
    limit: number,
    cursor: SessionPageCursor | null,
  ): Promise<Session[]> {
    const query = this.sessions
      .createQueryBuilder('session')
      .leftJoinAndSelect('session.metric', 'metric')
      .leftJoinAndSelect('session.weaknessFlags', 'weaknessFlag')
      .where('session.user_id = :userId', { userId })
      .orderBy('session.created_at', 'DESC')
      .addOrderBy('session.id', 'DESC')
      .take(limit);

    if (cursor !== null) {
      query.andWhere('(session.created_at, session.id) < (:createdAt, :id)', {
        createdAt: cursor.createdAt,
        id: cursor.id,
      });
    }

    return query.getMany();
  }
}
