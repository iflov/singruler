import type { EntityManager, Repository } from 'typeorm';

import { OutboxEvent } from '../../infra/outbox/entities/outbox-event.entity';
import { Session } from '../entities/session.entity';
import { SessionRepository } from './session.repository';

describe('SessionRepository', () => {
  it('stores uploaded state and its analysis event in one transaction', async () => {
    const session = Object.assign(new Session(), {
      id: '00000000-0000-4000-8000-000000000001',
      objectKey: 'users/user-1/sessions/session-1/recording.wav',
      status: 'pending' as const,
      userId: '00000000-0000-4000-8000-000000000002',
    });
    const event = Object.assign(new OutboxEvent(), { id: 'outbox-1' });
    const manager = {
      create: jest.fn().mockReturnValue(event),
      findOneOrFail: jest.fn().mockResolvedValue(session),
      save: jest
        .fn()
        .mockImplementation((entity: unknown, value: unknown) =>
          Promise.resolve(entity === Session ? session : value),
        ),
    } as unknown as EntityManager;
    const typeormRepository = {
      manager: {
        transaction: jest.fn((callback: (manager: EntityManager) => Promise<Session>) =>
          callback(manager),
        ),
      },
    } as unknown as Repository<Session>;
    const repository = new SessionRepository(typeormRepository);

    await expect(repository.markUploadedWithAnalysisOutbox(session)).resolves.toBe(session);

    expect(manager.save).toHaveBeenNthCalledWith(1, Session, session);
    expect(manager.create).toHaveBeenCalledWith(
      OutboxEvent,
      expect.objectContaining({
        aggregateId: session.id,
        eventType: 'analysis.requested',
        payload: {
          objectKey: session.objectKey,
          sessionId: session.id,
          userId: session.userId,
        },
      }),
    );
    expect(manager.save).toHaveBeenNthCalledWith(2, OutboxEvent, event);
  });
});
