import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';

import { RedisService } from '../redis/redis.service';
import { SessionJobsProducer } from './session-jobs.producer';

const redisUrl = process.env.REDIS_TEST_URL;
const describeRedis = redisUrl ? describe : describe.skip;

describeRedis('SessionJobsProducer with Redis', () => {
  const prefix = `srt1-test:${randomUUID()}`;
  const analysisStream = `${prefix}:analysis`;
  const feedbackStream = `${prefix}:feedback`;
  let redis: RedisService;
  let producer: SessionJobsProducer;

  beforeAll(() => {
    const url = new URL(redisUrl!);
    redis = new RedisService(
      {
        host: url.hostname,
        port: Number(url.port || 6379),
        db: Number(url.pathname.slice(1) || 0),
        lazyConnect: true,
      },
      true,
    );
    producer = new SessionJobsProducer(
      redis,
      new ConfigService({ ANALYSIS_STREAM: analysisStream, FEEDBACK_STREAM: feedbackStream }),
    );
  });

  afterAll(async () => {
    await redis.del(analysisStream, feedbackStream);
    await redis.onModuleDestroy();
  });

  it('retains all unread jobs beyond the former 10,000-entry limit', async () => {
    const count = 11_000;
    const analysisIds: string[] = [];
    const feedbackIds: string[] = [];
    // Use bounded batches to avoid making 22,000 concurrent requests.
    for (let offset = 0; offset < count; offset += 100) {
      const indexes = Array.from({ length: 100 }, (_, index) => offset + index);
      analysisIds.push(
        ...(await Promise.all(
          indexes.map((index) =>
            producer.enqueueAnalysis({
              objectKey: `users/user-1/${index}.wav`,
              sessionId: String(index),
              userId: 'user-1',
            }),
          ),
        )),
      );
      feedbackIds.push(
        ...(await Promise.all(
          indexes.map((index) =>
            index % 2 === 0
              ? producer.enqueueFeedback({ sessionId: String(index), userId: 'user-1' })
              : producer.enqueueReindex({ userId: 'user-1' }),
          ),
        )),
      );
    }

    const client = redis.getClient()!;
    for (const [stream, submittedIds] of [
      [analysisStream, analysisIds],
      [feedbackStream, feedbackIds],
    ] as const) {
      const retainedIds = (await client.xrange(stream, '-', '+')).map(([id]) => id);
      expect(retainedIds).toHaveLength(count);
      // Concurrent requests can be written in a different order while connecting.
      expect(new Set(retainedIds)).toEqual(new Set(submittedIds));
    }
  }, 60_000);
});
