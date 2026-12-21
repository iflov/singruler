import type { ConfigService } from '@nestjs/config';
import type { DataSource, EntityManager } from 'typeorm';

import type { SessionJobsProducer } from '../queue/session-jobs.producer';
import { AnalysisOutboxPublisher } from './analysis-outbox.publisher';
import { OutboxEvent } from './entities/outbox-event.entity';

describe('AnalysisOutboxPublisher', () => {
  function createHarness() {
    const event = Object.assign(new OutboxEvent(), {
      attemptCount: 0,
      availableAt: new Date(0),
      createdAt: new Date(0),
      dispatchedAt: null,
      eventType: 'analysis.requested' as const,
      id: 'outbox-1',
      lastError: null,
      payload: {
        objectKey: 'users/user-1/session-1.wav',
        sessionId: 'session-1',
        userId: 'user-1',
      },
    });
    const queryBuilder = {
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([event]),
      limit: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      setLock: jest.fn().mockReturnThis(),
      setOnLocked: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
    };
    const manager = {
      getRepository: jest.fn().mockReturnValue({
        createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
      }),
      save: jest.fn().mockImplementation((value: OutboxEvent) => Promise.resolve(value)),
    } as unknown as EntityManager;
    const dataSource = {
      transaction: jest.fn((callback: (manager: EntityManager) => Promise<number>) =>
        callback(manager),
      ),
    } as unknown as DataSource;
    const producer = {
      enqueueAnalysis: jest.fn().mockResolvedValue('entry-1'),
    } as unknown as SessionJobsProducer;
    const config = {
      get: jest.fn().mockReturnValue(true),
    } as unknown as ConfigService;
    const publisher = new AnalysisOutboxPublisher(dataSource, producer, config);

    return { event, manager, producer, publisher };
  }

  it('publishes the owner-scoped payload and marks the event dispatched', async () => {
    const { event, manager, producer, publisher } = createHarness();

    await expect(publisher.publishPending()).resolves.toBe(1);

    expect(producer.enqueueAnalysis).toHaveBeenCalledWith({
      objectKey: event.payload.objectKey,
      outboxId: event.id,
      sessionId: event.payload.sessionId,
      userId: event.payload.userId,
    });
    expect(event.dispatchedAt).toBeInstanceOf(Date);
    expect(manager.save).toHaveBeenCalledWith(event);
  });

  it('persists retry metadata instead of losing an event when Redis is unavailable', async () => {
    const { event, producer, publisher } = createHarness();
    jest.mocked(producer.enqueueAnalysis).mockRejectedValueOnce(new Error('redis unavailable'));

    await expect(publisher.publishPending()).resolves.toBe(0);

    expect(event.attemptCount).toBe(1);
    expect(event.availableAt.getTime()).toBeGreaterThan(Date.now());
    expect(event.dispatchedAt).toBeNull();
    expect(event.lastError).toBe('redis unavailable');
  });

  it('gives up on a hung enqueue instead of holding the batch transaction open', async () => {
    jest.useFakeTimers();
    try {
      const { event, producer, publisher } = createHarness();
      // ioredis buffers commands indefinitely while the queue is unreachable.
      jest.mocked(producer.enqueueAnalysis).mockReturnValueOnce(new Promise(() => undefined));

      const pending = publisher.publishPending();
      await jest.advanceTimersByTimeAsync(5_000);

      await expect(pending).resolves.toBe(0);
      expect(event.dispatchedAt).toBeNull();
      expect(event.attemptCount).toBe(1);
      expect(event.lastError).toContain('timed out');
    } finally {
      jest.useRealTimers();
    }
  });
});
