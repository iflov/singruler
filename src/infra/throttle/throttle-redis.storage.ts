import { Inject, Injectable } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface';
import type Redis from 'ioredis';

import { SESSION_REDIS } from '../redis/redis.constants';
import { RedisService } from '../redis/redis.service';

@Injectable()
export class ThrottleRedisStorage implements ThrottlerStorage {
  constructor(@Inject(SESSION_REDIS) private readonly sessionRedis: RedisService) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const client = await this.getClient();
    const hitKey = this.buildHitKey(throttlerName, key);
    const blockKey = `${hitKey}:blocked`;
    const blockTtlMs = await client.pttl(blockKey);

    if (blockTtlMs > 0) {
      return {
        isBlocked: true,
        timeToBlockExpire: this.toHeaderSeconds(blockTtlMs),
        timeToExpire: await this.getTimeToExpire(client, hitKey, ttl),
        totalHits: await this.getTotalHits(client, hitKey, limit + 1),
      };
    }

    const totalHits = await client.incr(hitKey);
    if (totalHits === 1) {
      await client.pexpire(hitKey, ttl);
    }

    const timeToExpire = await this.getTimeToExpire(client, hitKey, ttl);
    const isBlocked = totalHits > limit;

    if (isBlocked) {
      await client.psetex(blockKey, blockDuration, '1');
    }

    return {
      isBlocked,
      timeToBlockExpire: isBlocked ? this.toHeaderSeconds(blockDuration) : 0,
      timeToExpire,
      totalHits,
    };
  }

  private buildHitKey(throttlerName: string, key: string): string {
    return `throttle:${throttlerName}:${key}`;
  }

  private async getClient(): Promise<Redis> {
    const client = this.sessionRedis.getClient();

    if (client === null) {
      throw new Error(
        'Redis is disabled. Enable SESSION_REDIS_ENABLED to use distributed throttling.',
      );
    }

    if (client.status === 'wait') {
      await client.connect();
    }

    return client;
  }

  private async getTimeToExpire(client: Redis, key: string, ttl: number): Promise<number> {
    const ttlMs = await client.pttl(key);

    if (ttlMs >= 0) {
      return this.toHeaderSeconds(ttlMs);
    }

    await client.pexpire(key, ttl);
    return this.toHeaderSeconds(ttl);
  }

  private async getTotalHits(client: Redis, key: string, fallback: number): Promise<number> {
    const value = await client.get(key);
    const parsed = value === null ? Number.NaN : Number.parseInt(value, 10);

    return Number.isNaN(parsed) ? fallback : parsed;
  }

  private toHeaderSeconds(milliseconds: number): number {
    return Math.max(0, Math.ceil(milliseconds / 1000));
  }
}
