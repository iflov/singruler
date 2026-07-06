import { RedisService } from './redis.service';

interface MockRedisClient {
  connect: jest.Mock<Promise<void>, []>;
  del: jest.Mock<Promise<number>, [string, ...string[]]>;
  expire: jest.Mock<Promise<number>, [string, number]>;
  get: jest.Mock<Promise<string | null>, [string]>;
  getdel: jest.Mock<Promise<string | null>, [string]>;
  ping: jest.Mock<Promise<string>, []>;
  quit: jest.Mock<Promise<string>, []>;
  sadd: jest.Mock<Promise<number>, [string, ...string[]]>;
  scan: jest.Mock<Promise<[string, string[]]>, [string, 'MATCH', string, 'COUNT', number]>;
  smembers: jest.Mock<Promise<string[]>, [string]>;
  srem: jest.Mock<Promise<number>, [string, ...string[]]>;
  set: jest.Mock<Promise<string>, [string, string] | [string, string, 'EX', number]>;
  status: string;
  xadd: jest.Mock<Promise<string>, [string, '*', ...string[]]>;
}

let redisClient: MockRedisClient;

jest.mock('ioredis', () => {
  return jest.fn((): MockRedisClient => redisClient);
});

function createService(enabled = true): RedisService {
  return new RedisService(
    {
      host: 'redis.example.com',
      keyPrefix: 'app:',
      port: 6379,
    },
    enabled,
  );
}

describe('RedisService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    redisClient = {
      connect: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(1),
      expire: jest.fn().mockResolvedValue(1),
      get: jest.fn().mockResolvedValue('value'),
      getdel: jest.fn().mockResolvedValue('value'),
      ping: jest.fn().mockResolvedValue('PONG'),
      quit: jest.fn().mockResolvedValue('OK'),
      sadd: jest.fn().mockResolvedValue(1),
      scan: jest.fn().mockResolvedValue(['0', []]),
      smembers: jest.fn().mockResolvedValue(['member']),
      srem: jest.fn().mockResolvedValue(1),
      set: jest.fn().mockResolvedValue('OK'),
      status: 'ready',
      xadd: jest.fn().mockResolvedValue('1782372200000-0'),
    };
  });

  describe('constructor', () => {
    it('creates a Redis client when enabled is true', () => {
      const service = createService(true);

      expect(service.getClient()).not.toBeNull();
    });

    it('does not create a client when enabled is false', () => {
      const service = createService(false);

      expect(service.getClient()).toBeNull();
    });
  });

  describe('ping', () => {
    it('returns PONG when redis is enabled and connected', async () => {
      const service = createService(true);

      const result = await service.ping();

      expect(result).toBe('PONG');
    });

    it('returns DISABLED when redis is not enabled', async () => {
      const service = createService(false);

      const result = await service.ping();

      expect(result).toBe('DISABLED');
    });

    it('calls connect when client status is wait', async () => {
      const service = createService(true);
      const client = service.getClient()!;

      Object.defineProperty(client, 'status', { value: 'wait', writable: true });

      await service.ping();

      expect(client.connect).toHaveBeenCalled();
    });
  });

  describe('helpers', () => {
    it('sets, gets, and deletes values', async () => {
      const service = createService(true);
      const client = service.getClient()!;

      await expect(service.set('key', 'value', 60)).resolves.toBe('OK');
      await expect(service.get('key')).resolves.toBe('value');
      await expect(service.getDel('key')).resolves.toBe('value');
      await expect(service.del('key')).resolves.toBe(1);

      expect(client.set).toHaveBeenCalledWith('key', 'value', 'EX', 60);
      expect(client.get).toHaveBeenCalledWith('key');
      expect(client.getdel).toHaveBeenCalledWith('key');
      expect(client.del).toHaveBeenCalledWith('key');
    });

    it('uses SCAN instead of KEYS for delByPrefix', async () => {
      const service = createService(true);
      const client = service.getClient()!;

      client.scan = jest
        .fn()
        .mockResolvedValueOnce(['5', ['prefix:1', 'prefix:2']])
        .mockResolvedValueOnce(['0', ['prefix:3']]);
      client.del = jest.fn().mockResolvedValue(2).mockResolvedValueOnce(2).mockResolvedValueOnce(1);

      await expect(service.delByPrefix('prefix:')).resolves.toBe(3);
      expect(client.scan).toHaveBeenNthCalledWith(1, '0', 'MATCH', 'prefix:*', 'COUNT', 100);
      expect(client.scan).toHaveBeenNthCalledWith(2, '5', 'MATCH', 'prefix:*', 'COUNT', 100);
      expect(client.del).toHaveBeenNthCalledWith(1, 'prefix:1', 'prefix:2');
      expect(client.del).toHaveBeenNthCalledWith(2, 'prefix:3');
    });

    it('supports set membership helpers for session indexes', async () => {
      const service = createService(true);
      const client = service.getClient()!;

      await expect(service.sAdd('set-key', 'a', 'b')).resolves.toBe(1);
      await expect(service.sMembers('set-key')).resolves.toEqual(['member']);
      await expect(service.sRem('set-key', 'a')).resolves.toBe(1);
      await expect(service.expire('set-key', 60)).resolves.toBe(1);

      expect(client.sadd).toHaveBeenCalledWith('set-key', 'a', 'b');
      expect(client.smembers).toHaveBeenCalledWith('set-key');
      expect(client.srem).toHaveBeenCalledWith('set-key', 'a');
      expect(client.expire).toHaveBeenCalledWith('set-key', 60);
    });

    it('throws a clear error when disabled helpers are used without Redis', async () => {
      const service = createService(false);

      await expect(service.get('key')).rejects.toThrow(
        'Redis is disabled. Enable the configured Redis provider to use this feature.',
      );
    });

    it('adds entries to Redis Streams with XADD', async () => {
      const service = createService(true);
      const client = service.getClient()!;

      await expect(
        service.xAdd('analysis:jobs', {
          objectKey: 'users/user-id/sessions/session-id/recording.wav',
          sessionId: 'session-id',
          userId: 'user-id',
        }),
      ).resolves.toBe('1782372200000-0');

      expect(client.xadd).toHaveBeenCalledWith(
        'analysis:jobs',
        '*',
        'objectKey',
        'users/user-id/sessions/session-id/recording.wav',
        'sessionId',
        'session-id',
        'userId',
        'user-id',
      );
    });

    it('rejects empty XADD payloads', async () => {
      const service = createService(true);

      await expect(service.xAdd('analysis:jobs', {})).rejects.toThrow(
        'Redis XADD requires at least one field',
      );
    });
  });

  describe('onModuleDestroy', () => {
    it('calls quit when client exists and is not ended', async () => {
      const service = createService(true);
      const client = service.getClient()!;

      await service.onModuleDestroy();

      expect(client.quit).toHaveBeenCalled();
    });

    it('does not call quit when client status is end', async () => {
      const service = createService(true);
      const client = service.getClient()!;

      Object.defineProperty(client, 'status', { value: 'end', writable: true });

      await service.onModuleDestroy();

      expect(client.quit).not.toHaveBeenCalled();
    });
  });
});
