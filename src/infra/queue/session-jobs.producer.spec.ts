import type { ConfigService } from '@nestjs/config';

import type { RedisService } from '../redis/redis.service';
import { SessionJobsProducer } from './session-jobs.producer';

describe('SessionJobsProducer', () => {
  function createHarness() {
    const redis = {
      xAdd: jest.fn().mockResolvedValue('entry-1'),
    };
    const configService = {
      get: <T>(key: string): T | undefined =>
        ({
          ANALYSIS_STREAM: 'analysis:custom',
          FEEDBACK_STREAM: 'feedback:custom',
          STREAM_MAXLEN: 500,
        })[key] as T | undefined,
    } as ConfigService;
    const producer = new SessionJobsProducer(redis as unknown as RedisService, configService);

    return { producer, redis };
  }

  it('writes owner-scoped analysis jobs to the configured stream', async () => {
    const { producer, redis } = createHarness();

    await expect(
      producer.enqueueAnalysis({
        objectKey: 'users/user-1/recording.wav',
        sessionId: 'session-1',
        userId: 'user-1',
      }),
    ).resolves.toBe('entry-1');
    expect(redis.xAdd).toHaveBeenCalledWith(
      'analysis:custom',
      {
        objectKey: 'users/user-1/recording.wav',
        sessionId: 'session-1',
        userId: 'user-1',
      },
      { maxLen: 500 },
    );
  });

  it('serializes feedback force as an explicit Redis Stream string', async () => {
    const { producer, redis } = createHarness();

    await producer.enqueueFeedback({ force: true, sessionId: 'session-1', userId: 'user-1' });
    await producer.enqueueFeedback({ sessionId: 'session-2', userId: 'user-1' });

    expect(redis.xAdd).toHaveBeenNthCalledWith(
      1,
      'feedback:custom',
      {
        force: 'true',
        sessionId: 'session-1',
        type: 'feedback',
        userId: 'user-1',
      },
      { maxLen: 500 },
    );
    expect(redis.xAdd).toHaveBeenNthCalledWith(
      2,
      'feedback:custom',
      {
        force: 'false',
        sessionId: 'session-2',
        type: 'feedback',
        userId: 'user-1',
      },
      { maxLen: 500 },
    );
  });

  it('writes reindex jobs without session data to the feedback stream', async () => {
    const { producer, redis } = createHarness();

    await producer.enqueueReindex({ userId: 'admin-1' });

    expect(redis.xAdd).toHaveBeenCalledWith(
      'feedback:custom',
      {
        type: 'reindex',
        userId: 'admin-1',
      },
      { maxLen: 500 },
    );
  });
});
