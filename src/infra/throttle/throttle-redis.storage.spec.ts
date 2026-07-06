import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface';
import Redis from 'ioredis-mock';

import type { RedisService } from '../redis/redis.service';
import { ThrottleRedisStorage } from './throttle-redis.storage';

function createStorage(redis: Redis): ThrottleRedisStorage {
  return new ThrottleRedisStorage({
    getClient: () => redis,
  } as RedisService);
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

describe('ThrottleRedisStorage', () => {
  let redis: Redis;
  let storage: ThrottleRedisStorage;

  beforeEach(() => {
    redis = new Redis({ keyPrefix: 'sess:' });
    storage = createStorage(redis);
  });

  afterEach(async () => {
    await redis.quit();
  });

  it('sets a TTL on the first hit and resets after expiry', async () => {
    const first = await storage.increment('upload:user-1', 40, 10, 40, 'upload');
    const second = await storage.increment('upload:user-1', 40, 10, 40, 'upload');

    expect(first.totalHits).toBe(1);
    expect(second.totalHits).toBe(2);
    await expect(redis.pttl('throttle:upload:upload:user-1')).resolves.toBeGreaterThan(0);

    await sleep(60);

    const afterExpiry = await storage.increment('upload:user-1', 40, 10, 40, 'upload');
    expect(afterExpiry.totalHits).toBe(1);
  });

  it('keeps independent counters for different throttlers and identifiers', async () => {
    await storage.increment('identifier-a', 1_000, 10, 1_000, 'default');
    await storage.increment('identifier-a', 1_000, 10, 1_000, 'upload');
    await storage.increment('identifier-b', 1_000, 10, 1_000, 'upload');

    await expect(redis.get('throttle:default:identifier-a')).resolves.toBe('1');
    await expect(redis.get('throttle:upload:identifier-a')).resolves.toBe('1');
    await expect(redis.get('throttle:upload:identifier-b')).resolves.toBe('1');
  });

  it('increments the same key atomically across concurrent hits', async () => {
    const results: ThrottlerStorageRecord[] = await Promise.all(
      Array.from({ length: 25 }, () =>
        storage.increment('concurrent', 1_000, 100, 1_000, 'default'),
      ),
    );

    expect(Math.max(...results.map((result) => result.totalHits))).toBe(25);
    await expect(redis.get('throttle:default:concurrent')).resolves.toBe('25');
  });

  it('returns blocked records after the configured limit is exceeded', async () => {
    await storage.increment('limited', 1_000, 2, 1_000, 'upload');
    await storage.increment('limited', 1_000, 2, 1_000, 'upload');
    const blocked = await storage.increment('limited', 1_000, 2, 1_000, 'upload');

    expect(blocked).toMatchObject({
      isBlocked: true,
      totalHits: 3,
    });
    expect(blocked.timeToBlockExpire).toBeGreaterThan(0);
  });
});
