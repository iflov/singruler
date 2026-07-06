import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import type { Repository } from 'typeorm';

import type { RedisService } from '../infra/redis/redis.service';
import type { AuthEvent } from './entities/auth-event.entity';
import type { TokenFamily } from './entities/token-family.entity';
import { AuthEventRepository } from './repository/auth-event.repository';
import { TokenFamilyRepository } from './repository/token-family.repository';
import { TokenService } from './token.service';

class FakeSessionRedis {
  failDelete = false;
  private readonly strings = new Map<string, string>();
  private readonly sets = new Map<string, Set<string>>();

  set(key: string, value: string): Promise<'OK'> {
    this.strings.set(key, value);
    return Promise.resolve('OK');
  }

  get(key: string): Promise<string | null> {
    return Promise.resolve(this.strings.get(key) ?? null);
  }

  sAdd(key: string, ...members: string[]): Promise<number> {
    const set = this.sets.get(key) ?? new Set<string>();
    const before = set.size;

    for (const member of members) {
      set.add(member);
    }

    this.sets.set(key, set);
    return Promise.resolve(set.size - before);
  }

  sMembers(key: string): Promise<string[]> {
    return Promise.resolve([...(this.sets.get(key) ?? new Set<string>())]);
  }

  expire(): Promise<number> {
    return Promise.resolve(1);
  }

  del(...keys: string[]): Promise<number> {
    if (this.failDelete) {
      return Promise.reject(new Error('redis down'));
    }

    let deleted = 0;

    for (const key of keys) {
      if (this.strings.delete(key)) {
        deleted += 1;
      }
      if (this.sets.delete(key)) {
        deleted += 1;
      }
    }

    return Promise.resolve(deleted);
  }
}

interface TokenFamilyMockRepository {
  create: jest.Mock<TokenFamily, [Partial<TokenFamily>]>;
  findOne: jest.Mock<Promise<TokenFamily | null>, [{ where: { id: string } }]>;
  save: jest.Mock<Promise<TokenFamily>, [TokenFamily]>;
}

interface AuthEventMockRepository {
  create: jest.Mock<AuthEvent, [Partial<AuthEvent>]>;
  insert: jest.Mock<Promise<unknown>, [AuthEvent]>;
}

function createConfigService(): ConfigService {
  return {
    get: <T>(key: string): T | undefined => {
      const values: Record<string, unknown> = {
        JWT_REFRESH_TTL_DAYS: 14,
      };

      return values[key] as T | undefined;
    },
  } as ConfigService;
}

function createService() {
  const family: TokenFamily = {
    createdAt: new Date('2026-06-25T00:00:00.000Z'),
    id: '00000000-0000-4000-8000-000000000001',
    revokedAt: null,
    revokeReason: null,
    userId: '00000000-0000-4000-8000-000000000002',
  };
  const tokenFamilies: TokenFamilyMockRepository = {
    create: jest.fn((value: Partial<TokenFamily>): TokenFamily => value as TokenFamily),
    findOne: jest.fn().mockResolvedValue(family),
    save: jest.fn((value: TokenFamily): Promise<TokenFamily> => Promise.resolve(value)),
  };
  const authEvents: AuthEventMockRepository = {
    create: jest.fn((value: Partial<AuthEvent>): AuthEvent => value as AuthEvent),
    insert: jest.fn().mockResolvedValue({ identifiers: [], generatedMaps: [], raw: [] }),
  };
  const jwtService = {
    signAsync: jest.fn().mockResolvedValue('access-token'),
  } as Pick<JwtService, 'signAsync'>;
  const redis = new FakeSessionRedis();
  const tokenFamilyRepository = new TokenFamilyRepository(
    tokenFamilies as unknown as Repository<TokenFamily>,
  );
  const authEventRepository = new AuthEventRepository(
    authEvents as unknown as Repository<AuthEvent>,
  );
  const service = new TokenService(
    jwtService as JwtService,
    createConfigService(),
    redis as unknown as RedisService,
    tokenFamilyRepository,
    authEventRepository,
  );

  return { authEvents, family, redis, service, tokenFamilies };
}

describe('TokenService', () => {
  it('issues a JWT access token through JwtService', async () => {
    const { service } = createService();

    await expect(
      service.issueAccess({
        email: 'user@example.com',
        id: '00000000-0000-4000-8000-000000000002',
      }),
    ).resolves.toBe('access-token');
  });

  it('rotates refresh tokens and marks the previous token as used', async () => {
    const { service } = createService();
    const issued = await service.issueRefresh(
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000001',
    );

    const rotated = await service.rotate(issued.rawToken);

    expect(rotated.userId).toBe('00000000-0000-4000-8000-000000000002');
    expect(rotated.familyId).toBe('00000000-0000-4000-8000-000000000001');
    expect(rotated.refreshToken.rawToken).not.toBe(issued.rawToken);
  });

  it('detects reuse of a rotated token and revokes the family', async () => {
    const { family, service, tokenFamilies } = createService();
    const issued = await service.issueRefresh(family.userId, family.id);

    await service.rotate(issued.rawToken);
    await expect(service.rotate(issued.rawToken)).rejects.toBeInstanceOf(UnauthorizedException);

    expect(family.revokedAt).toBeInstanceOf(Date);
    expect(family.revokeReason).toBe('refresh_reuse');
    expect(tokenFamilies.save).toHaveBeenCalledWith(family);
  });

  it('keeps Postgres revoke/audit state when Redis deletion fails during reuse handling', async () => {
    const { authEvents, family, redis, service, tokenFamilies } = createService();
    const issued = await service.issueRefresh(family.userId, family.id);

    await service.rotate(issued.rawToken);
    redis.failDelete = true;
    await expect(service.rotate(issued.rawToken)).rejects.toBeInstanceOf(UnauthorizedException);

    expect(family.revokedAt).toBeInstanceOf(Date);
    expect(tokenFamilies.save).toHaveBeenCalledWith(family);
    expect(authEvents.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        familyId: family.id,
        type: 'revoke',
        userId: family.userId,
      }),
    );
  });
});
