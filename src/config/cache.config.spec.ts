import type { ConfigService } from '@nestjs/config';

import { buildCacheOptions } from './cache.config';

function createConfigService(values: Record<string, unknown>): ConfigService {
  return {
    get: <T>(key: string) => values[key] as T,
  } as ConfigService;
}

describe('buildCacheOptions', () => {
  it('builds an in-memory cache by default when session Redis is not enabled', () => {
    const config = createConfigService({ SESSION_REDIS_ENABLED: 'false' });
    const options = buildCacheOptions(config);

    const memoryStore = options.stores[0]?.opts.store as unknown as {
      _lruSize: number;
      _ttl: number;
      constructor: { name: string };
    };

    expect(options.ttl).toBe(60_000);
    expect(options.stores).toHaveLength(1);
    expect(memoryStore.constructor.name).toBe('CacheableMemory');
    expect(memoryStore._lruSize).toBe(5_000);
    expect(memoryStore._ttl).toBe(60_000);
  });

  it('adds a session Redis-backed cache store when session Redis is enabled', () => {
    const config = createConfigService({
      CACHE_TTL: 15_000,
      SESSION_REDIS_ENABLED: 'true',
      SESSION_REDIS_HOST: 'redis-session.example.com',
      SESSION_REDIS_KEY_PREFIX: 'sess-cache:',
      SESSION_REDIS_PASSWORD: 'p@ss',
      SESSION_REDIS_PORT: 6380,
    });

    const options = buildCacheOptions(config);
    const redisStore = options.stores[1] as unknown as {
      _namespace: string;
      _store: {
        _client: {
          options: {
            url: string;
          };
        };
      };
    };

    expect(options.ttl).toBe(15_000);
    expect(options.stores).toHaveLength(2);
    expect(redisStore._namespace).toBe('sess-cache:');
    expect(redisStore._store._client.options.url).toBe(
      'redis://:p%40ss@redis-session.example.com:6380/0',
    );
  });
});
