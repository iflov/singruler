import type { ConfigService } from '@nestjs/config';
import type { RedisOptions } from 'ioredis';
import { type AddressInfo, createServer, type Server, type Socket } from 'net';

import { buildRedisOptions, buildSessionRedisOptions } from '../../config/redis.config';
import { RedisService } from './redis.service';

function reply(request: string): string {
  const commands = request.match(/\*\d+\r\n\$\d+\r\n(\w+)/g) ?? [];

  return commands
    .map((command) => {
      if (/ping$/i.test(command)) {
        return '+PONG\r\n';
      }

      return /info$/i.test(command) ? '$9\r\nloading:0\r\n' : '+OK\r\n';
    })
    .join('');
}

async function pingWithin(service: RedisService, timeoutMs: number): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<string>((resolve) => {
    timer = setTimeout(resolve, timeoutMs, 'NO REPLY');
  });
  const ping = service.ping().catch((error: Error) => error.message);

  return Promise.race([ping, timeout]).finally(() => clearTimeout(timer));
}

describe('RedisService reconnection', () => {
  const sockets = new Set<Socket>();
  let connections = 0;
  let server: Server;
  let service: RedisService;

  beforeEach(async () => {
    connections = 0;
    server = createServer((socket) => {
      connections += 1;
      sockets.add(socket);
      socket.on('error', () => undefined);
      socket.on('close', () => sockets.delete(socket));

      // A restarting Redis can accept a connection and close it before it replies.
      if (connections === 2) {
        socket.destroy();
        return;
      }

      socket.on('data', (data) => socket.write(reply(data.toString())));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });

  afterEach(async () => {
    service.getClient()?.disconnect();
    sockets.forEach((socket) => socket.destroy());
    await new Promise((resolve) => server.close(resolve));
  });

  it.each<[string, (configService: ConfigService) => RedisOptions]>([
    ['queue', buildRedisOptions],
    ['session', buildSessionRedisOptions],
  ])('recovers the %s client when a reconnect closes immediately', async (_, buildOptions) => {
    const { port } = server.address() as AddressInfo;
    const configService = { get: () => undefined } as unknown as ConfigService;
    service = new RedisService({ ...buildOptions(configService), host: '127.0.0.1', port }, true);
    service.getClient()?.on('error', () => undefined);

    expect(await pingWithin(service, 1_000)).toBe('PONG');

    sockets.forEach((socket) => socket.destroy());
    await new Promise((resolve) => setTimeout(resolve, 600));

    expect(await pingWithin(service, 1_000)).toBe('PONG');
    expect(connections).toBe(3);
  });
});
