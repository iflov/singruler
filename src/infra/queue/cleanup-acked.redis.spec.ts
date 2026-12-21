import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import Redis from 'ioredis';

const redisUrl = process.env.REDIS_TEST_URL;
const describeRedis = redisUrl ? describe : describe.skip;
type StreamEntry = [string, string[]];

describeRedis('two-stage legacy stream cleanup with Redis', () => {
  let redis: Redis;
  let stream: string;
  const group = 'test-workers';
  const script = readFileSync(join(__dirname, 'cleanup-acked.lua'), 'utf8');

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

  async function candidates(batchSize = 2): Promise<StreamEntry[]> {
    let cursor = '-';
    const result: StreamEntry[] = [];
    do {
      const [entries, nextCursor] = (await redis.eval(
        script,
        1,
        stream,
        group,
        'dry-run',
        cursor,
        String(batchSize),
      )) as [StreamEntry[], string];
      result.push(...entries);
      cursor = nextCursor;
    } while (cursor !== '');
    return result;
  }

  async function apply(...ids: string[]): Promise<number> {
    return (await redis.eval(script, 1, stream, group, 'apply', ...ids)) as number;
  }

  async function seedMixed(): Promise<void> {
    for (let index = 1; index <= 6; index += 1) {
      await redis.xadd(stream, `${index}-0`, 'job', String(index));
    }
    await redis.xgroup('CREATE', stream, group, '0-0');
    await redis.xreadgroup('GROUP', group, 'worker-1', 'COUNT', 4, 'STREAMS', stream, '>');
    await redis.xack(stream, group, '2-0', '4-0');
  }

  it('exports candidate IDs and payloads without changing Redis, then deletes only approved IDs', async () => {
    await seedMixed();
    const before = await redis.xrange(stream, '-', '+');
    const pendingBefore = await redis.xpending(stream, group);
    const expected = [
      ['2-0', ['job', '2']],
      ['4-0', ['job', '4']],
    ];

    await expect(redis.eval(script, 1, stream, group)).resolves.toEqual([expected, '']);
    expect(await candidates()).toEqual(expected);
    expect(await redis.xrange(stream, '-', '+')).toEqual(before);
    expect(await redis.xpending(stream, group)).toEqual(pendingBefore);

    expect(await apply()).toBe(0);
    expect(await apply('2-0')).toBe(1);
    expect((await redis.xrange(stream, '-', '+')).map(([id]) => id)).toEqual([
      '1-0',
      '3-0',
      '4-0',
      '5-0',
      '6-0',
    ]);
    expect(await redis.xpending(stream, group)).toEqual(pendingBefore);
    expect(await apply('2-0')).toBe(0);
    expect(await apply('4-0')).toBe(1);
    expect(await apply('2-0', '4-0')).toBe(0);
    expect(await redis.xlen(stream)).toBe(4);
  });

  it('does not delete never-delivered entries skipped by a dollar-created group without explicit approval', async () => {
    for (const id of ['1-0', '2-0', '3-0']) {
      await redis.xadd(stream, id, 'job', id);
    }
    await redis.xgroup('CREATE', stream, group, '$');
    const before = await redis.xrange(stream, '-', '+');

    expect(await candidates()).toEqual(before);
    expect(await apply()).toBe(0);
    expect(await redis.xrange(stream, '-', '+')).toEqual(before);
  });

  it.each(['1-0', '5-0', '7-0', '2', '2-', '$', '2-0x', '18446744073709551616-0'])(
    'rejects an entire apply containing invalid, pending, or undelivered ID %s',
    async (invalidId) => {
      await seedMixed();
      const before = await redis.xrange(stream, '-', '+');
      const pendingBefore = await redis.xpending(stream, group);

      await expect(apply('2-0', invalidId)).rejects.toThrow();
      expect(await redis.xrange(stream, '-', '+')).toEqual(before);
      expect(await redis.xpending(stream, group)).toEqual(pendingBefore);
    },
  );

  it.each([
    { groups: [] },
    { groups: ['different-workers'] },
    { groups: [group, 'other-workers'] },
  ])('refuses dry-run and apply for unexpected group list %j', async ({ groups }) => {
    await redis.xadd(stream, '1-0', 'job', '1');
    for (const name of groups) {
      await redis.xgroup('CREATE', stream, name, '1-0');
    }
    await expect(candidates()).rejects.toThrow();
    await expect(apply('1-0')).rejects.toThrow();
    expect(await redis.xlen(stream)).toBe(1);
  });

  it.each([
    ['9007199254740992-0', '9007199254740993-0'],
    ['1-9007199254740992', '1-9007199254740993'],
  ])('compares large stream IDs %s and %s exactly', async (delivered, unread) => {
    await redis.xadd(stream, delivered, 'job', 'delivered');
    await redis.xadd(stream, unread, 'job', 'unread');
    await redis.xgroup('CREATE', stream, group, '0-0');
    await redis.xreadgroup('GROUP', group, 'worker-1', 'COUNT', 1, 'STREAMS', stream, '>');
    await redis.xack(stream, group, delivered);

    expect(await candidates()).toEqual([[delivered, ['job', 'delivered']]]);
    await expect(apply(delivered, unread)).rejects.toThrow();
    expect(await redis.xlen(stream)).toBe(2);
    expect(await apply(delivered)).toBe(1);
    expect(await redis.xrange(stream, '-', '+')).toEqual([[unread, ['job', 'unread']]]);
  });
});
