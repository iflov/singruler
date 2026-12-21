import { Injectable, OnModuleDestroy } from '@nestjs/common';
import type { RedisOptions } from 'ioredis';
import Redis from 'ioredis';

@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly client: Redis | null;

  constructor(
    options: RedisOptions,
    private readonly enabled: boolean,
  ) {
    this.client = enabled ? new Redis(options) : null;
  }

  getClient(): Redis | null {
    return this.client;
  }

  async ping(): Promise<string> {
    const client = await this.getConnectedClientOrNull();

    if (client === null) {
      return 'DISABLED';
    }

    return client.ping();
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<'OK'> {
    const client = await this.getRequiredConnectedClient();

    if (ttlSeconds === undefined) {
      return client.set(key, value);
    }

    return client.set(key, value, 'EX', ttlSeconds);
  }

  async get(key: string): Promise<string | null> {
    const client = await this.getRequiredConnectedClient();
    return client.get(key);
  }

  async getDel(key: string): Promise<string | null> {
    const client = await this.getRequiredConnectedClient();
    return client.getdel(key);
  }

  async del(...keys: string[]): Promise<number> {
    if (keys.length === 0) {
      return 0;
    }

    const client = await this.getRequiredConnectedClient();
    return client.del(...keys);
  }

  async delByPrefix(prefix: string): Promise<number> {
    const client = await this.getRequiredConnectedClient();
    let cursor = '0';
    let deleted = 0;

    do {
      const [nextCursor, keys] = await client.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 100);
      cursor = nextCursor;

      if (keys.length > 0) {
        deleted += await client.del(...keys);
      }
    } while (cursor !== '0');

    return deleted;
  }

  async sAdd(key: string, ...members: string[]): Promise<number> {
    if (members.length === 0) {
      return 0;
    }

    const client = await this.getRequiredConnectedClient();
    return client.sadd(key, ...members);
  }

  async sMembers(key: string): Promise<string[]> {
    const client = await this.getRequiredConnectedClient();
    return client.smembers(key);
  }

  async sRem(key: string, ...members: string[]): Promise<number> {
    if (members.length === 0) {
      return 0;
    }

    const client = await this.getRequiredConnectedClient();
    return client.srem(key, ...members);
  }

  async expire(key: string, ttlSeconds: number): Promise<number> {
    const client = await this.getRequiredConnectedClient();
    return client.expire(key, ttlSeconds);
  }

  async xAdd(
    stream: string,
    fields: Record<string, string>,
    options: { maxLen?: number } = {},
  ): Promise<string> {
    const entries = Object.entries(fields);

    if (entries.length === 0) {
      throw new Error('Redis XADD requires at least one field');
    }

    const client = await this.getRequiredConnectedClient();
    const flatFields = entries.flatMap(([key, value]) => [key, value]);
    // XACK does not delete entries, so an untrimmed stream grows forever and a
    // consumer group recreated with id=0-0 replays the whole history.
    const trim = options.maxLen === undefined ? [] : ['MAXLEN', '~', String(options.maxLen)];

    const entryId = await client.xadd(stream, ...trim, '*', ...flatFields);

    if (entryId === null) {
      throw new Error('Redis XADD did not return an entry id');
    }

    return entryId;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client !== null && this.client.status !== 'end') {
      await this.client.quit();
    }
  }

  private async getConnectedClientOrNull(): Promise<Redis | null> {
    if (this.client === null) {
      return null;
    }

    if (this.client.status === 'wait') {
      await this.client.connect();
    }

    return this.client;
  }

  private async getRequiredConnectedClient(): Promise<Redis> {
    const client = await this.getConnectedClientOrNull();

    if (client === null) {
      throw new Error(
        'Redis is disabled. Enable the configured Redis provider to use this feature.',
      );
    }

    return client;
  }
}
