import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { OutboxEvent } from '../../infra/outbox/entities/outbox-event.entity';
import { Session } from '../entities/session.entity';

interface CreatePendingSessionInput {
  contentType: string;
  id: string;
  memo: string | null;
  objectKey: string;
  originalFilename: string;
  songTitle: string | null;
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
      memo: input.memo,
      objectKey: input.objectKey,
      originalFilename: input.originalFilename,
      songTitle: input.songTitle,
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
      // take() with joins makes TypeORM resolve orderBy against entity metadata, so
      // this must be the property name; the column name throws at query time.
      .orderBy('session.createdAt', 'DESC')
      .addOrderBy('session.id', 'DESC')
      .take(limit);

    if (cursor !== null) {
      // created_at is timestamptz (microseconds) but the driver hands back a JS
      // Date (milliseconds), so a cursor carrying the truncated value would skip
      // every row inside the sub-millisecond gap. Resolve the boundary row in the
      // database instead so the comparison runs at full precision. The subquery
      // is owner-scoped, so a foreign cursor id yields NULL and an empty page.
      query.andWhere(
        '(session.created_at, session.id) < (SELECT cursor_row.created_at, cursor_row.id' +
          ' FROM sessions cursor_row' +
          ' WHERE cursor_row.id = :cursorId AND cursor_row.user_id = :userId)',
        { cursorId: cursor.id },
      );
    }

    return query.getMany();
  }
}
