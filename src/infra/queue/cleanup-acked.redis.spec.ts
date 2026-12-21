import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import Redis from 'ioredis';

const redisUrl = process.env.REDIS_TEST_URL;
const describeRedis = redisUrl ? describe : describe.skip;

describeRedis('legacy acknowledged stream cleanup with Redis', () => {
  let redis: Redis;
  let stream: string;
  const group = 'test-workers';

  beforeAll(() => {
    redis = new Redis(redisUrl!);
  });

  beforeEach(() => {
    stream = `srt1-cleanup:${randomUUID()}`;
  });

  afterEach(async () => {
    await redis.del(stream);
  });

  afterAll(async () => {
    await redis.quit();
  });

  async function cleanup(mode?: 'apply', batchSize = 2): Promise<number> {
    const script = readFileSync(join(__dirname, 'cleanup-acked.lua'), 'utf8');
    let cursor = '-';
    let total = 0;
    do {
      const args =
        mode === undefined
          ? ['dry-run', cursor, String(batchSize)]
          : [mode, cursor, String(batchSize)];
      const [count, nextCursor] = (await redis.eval(script, 1, stream, ...args)) as [
        number,
        string,
      ];
      total += count;
      cursor = nextCursor;
    } while (cursor !== '');
    return total;
  }

  it('preserves pending and unread entries, counts dry-run candidates, and is idempotent', async () => {
    for (let index = 1; index <= 6; index += 1) {
      await redis.xadd(stream, `${index}-0`, 'job', String(index));
    }
    await redis.xgroup('CREATE', stream, group, '0-0');
    await redis.xreadgroup('GROUP', group, 'worker-1', 'COUNT', 4, 'STREAMS', stream, '>');
    await redis.xack(stream, group, '2-0', '4-0');

    const before = await redis.xrange(stream, '-', '+');
    const pendingBefore = await redis.xpending(stream, group);

    const script = readFileSync(join(__dirname, 'cleanup-acked.lua'), 'utf8');
    // Omitting the mode must also be safe.
    await expect(redis.eval(script, 1, stream)).resolves.toEqual([2, '']);
    expect(await cleanup()).toBe(2);
    expect(await redis.xrange(stream, '-', '+')).toEqual(before);
    expect(await redis.xpending(stream, group)).toEqual(pendingBefore);

    expect(await cleanup('apply')).toBe(2);
    expect((await redis.xrange(stream, '-', '+')).map(([id]) => id)).toEqual([
      '1-0',
      '3-0',
      '5-0',
      '6-0',
    ]);
    expect(await redis.xpending(stream, group)).toEqual(pendingBefore);
    expect(await cleanup('apply')).toBe(0);
    expect(await redis.xlen(stream)).toBe(4);
  });

  it.each([0, 2])('refuses to delete when %i consumer groups exist', async (groupCount) => {
    await redis.xadd(stream, '1-0', 'job', '1');
    if (groupCount === 2) {
      for (const name of [group, 'other-workers']) {
        await redis.xgroup('CREATE', stream, name, '1-0');
      }
    }
    await expect(cleanup('apply')).rejects.toThrow('exactly one consumer group');
    expect(await redis.xlen(stream)).toBe(1);
  });
});
