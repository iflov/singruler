import { createHash } from 'node:crypto';

import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';

import type { RedisService } from '../infra/redis/redis.service';
import type { AuthEvent } from './entities/auth-event.entity';
import type { OAuthIdentity } from './entities/oauth-identity.entity';
import type { TokenFamily } from './entities/token-family.entity';
import type { User } from './entities/user.entity';
import { OAuthService } from './oauth.service';
import type {
  OAuthAuthorizationUrlArgs,
  OAuthCodeExchangeArgs,
  OAuthIdTokenVerificationArgs,
  OAuthProfile,
  OAuthProvider,
} from './oauth/oauth-provider.port';
import { AuthEventRepository } from './repository/auth-event.repository';
import { OAuthIdentityRepository } from './repository/oauth-identity.repository';
import { UserRepository } from './repository/user.repository';
import type { TokenService } from './token.service';

class FakeSessionRedis {
  readonly strings = new Map<string, string>();

  set(key: string, value: string): Promise<'OK'> {
    this.strings.set(key, value);
    return Promise.resolve('OK');
  }

  get(key: string): Promise<string | null> {
    return Promise.resolve(this.strings.get(key) ?? null);
  }

  getDel(key: string): Promise<string | null> {
    const value = this.strings.get(key) ?? null;
    this.strings.delete(key);
    return Promise.resolve(value);
  }

  del(...keys: string[]): Promise<number> {
    let deleted = 0;

    for (const key of keys) {
      if (this.strings.delete(key)) {
        deleted += 1;
      }
    }

    return Promise.resolve(deleted);
  }
}

class FakeUserTypeOrmRepository {
  readonly rows: User[] = [];
  private nextId = 1;

  create(value: Partial<User>): User {
    return value as User;
  }

  findOne(args: { where: Partial<Pick<User, 'email' | 'id'>> }): Promise<User | null> {
    const row =
      args.where.id !== undefined
        ? this.rows.find((user) => user.id === args.where.id)
        : this.rows.find((user) => user.email === args.where.email);

    return Promise.resolve(row ?? null);
  }

  save(value: User): Promise<User> {
    const user: User = {
      createdAt: value.createdAt ?? new Date('2026-06-29T00:00:00.000Z'),
      email: value.email,
      id: value.id ?? `user-${this.nextId++}`,
      passwordHash: value.passwordHash ?? null,
      updatedAt: value.updatedAt ?? new Date('2026-06-29T00:00:00.000Z'),
    };

    this.rows.push(user);
    return Promise.resolve(user);
  }
}

class FakeOAuthIdentityTypeOrmRepository {
  readonly rows: OAuthIdentity[] = [];
  private nextId = 1;

  create(value: Partial<OAuthIdentity>): OAuthIdentity {
    return value as OAuthIdentity;
  }

  findOne(args: {
    where: Partial<Pick<OAuthIdentity, 'provider' | 'providerUserId' | 'userId'>>;
  }): Promise<OAuthIdentity | null> {
    const row = this.rows.find((identity) => {
      if (args.where.provider !== undefined && identity.provider !== args.where.provider) {
        return false;
      }
      if (
        args.where.providerUserId !== undefined &&
        identity.providerUserId !== args.where.providerUserId
      ) {
        return false;
      }
      if (args.where.userId !== undefined && identity.userId !== args.where.userId) {
        return false;
      }

      return true;
    });

    return Promise.resolve(row ?? null);
  }

  save(value: OAuthIdentity): Promise<OAuthIdentity> {
    const duplicate = this.rows.some(
      (identity) =>
        identity.provider === value.provider && identity.providerUserId === value.providerUserId,
    );

    if (duplicate) {
      return Promise.reject(new Error('duplicate identity'));
    }

    const identity: OAuthIdentity = {
      createdAt: value.createdAt ?? new Date('2026-06-29T00:00:00.000Z'),
      email: value.email,
      id: value.id ?? `identity-${this.nextId++}`,
      provider: value.provider,
      providerUserId: value.providerUserId,
      userId: value.userId,
    };

    this.rows.push(identity);
    return Promise.resolve(identity);
  }
}

class FakeAuthEventTypeOrmRepository {
  readonly rows: AuthEvent[] = [];

  create(value: Partial<AuthEvent>): AuthEvent {
    return value as AuthEvent;
  }

  insert(value: AuthEvent): Promise<unknown> {
    this.rows.push(value);
    return Promise.resolve({ identifiers: [], generatedMaps: [], raw: [] });
  }
}

class FakeOAuthProvider implements OAuthProvider {
  authorizationArgs: OAuthAuthorizationUrlArgs | null = null;
  exchangeArgs: OAuthCodeExchangeArgs | null = null;
  profile: OAuthProfile = {
    email: 'google@example.com',
    emailVerified: true,
    providerUserId: 'google-sub-1',
  };
  verifyError: Error | null = null;
  verifyArgs: OAuthIdTokenVerificationArgs | null = null;

  buildAuthorizationUrl(args: OAuthAuthorizationUrlArgs): string {
    this.authorizationArgs = args;
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.searchParams.set('state', args.state);
    url.searchParams.set('code_challenge', args.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('nonce', args.nonce);
    url.searchParams.set('redirect_uri', args.redirectUri);
    url.searchParams.set('scope', 'openid email profile');

    return url.toString();
  }

  exchangeCode(args: OAuthCodeExchangeArgs): Promise<{ idToken: string }> {
    this.exchangeArgs = args;
    return Promise.resolve({ idToken: 'id-token' });
  }

  verifyAndExtract(args: OAuthIdTokenVerificationArgs): Promise<OAuthProfile> {
    this.verifyArgs = args;

    if (this.verifyError !== null) {
      return Promise.reject(this.verifyError);
    }

    return Promise.resolve(this.profile);
  }
}

function createConfigService(values: Record<string, unknown> = {}): ConfigService {
  return {
    get: <T>(key: string): T | undefined => {
      const defaults: Record<string, unknown> = {
        GOOGLE_OAUTH_REDIRECT_URI: 'http://localhost:3000/v1/auth/oauth/google/callback',
        OAUTH_ALLOWED_RETURN_ORIGINS: 'http://localhost:3002',
        OAUTH_STATE_TTL_SEC: 600,
        WEB_ORIGIN: 'http://localhost:3002',
      };

      return { ...defaults, ...values }[key] as T | undefined;
    },
  } as ConfigService;
}

function createHarness() {
  const users = new FakeUserTypeOrmRepository();
  const identities = new FakeOAuthIdentityTypeOrmRepository();
  const authEvents = new FakeAuthEventTypeOrmRepository();
  const userRepository = new UserRepository(users as unknown as Repository<User>);
  const identityRepository = new OAuthIdentityRepository(
    identities as unknown as Repository<OAuthIdentity>,
  );
  const authEventRepository = new AuthEventRepository(
    authEvents as unknown as Repository<AuthEvent>,
  );
  const redis = new FakeSessionRedis();
  const provider = new FakeOAuthProvider();
  const tokenService = {
    createFamily: jest.fn((userId: string): Promise<TokenFamily> => {
      return Promise.resolve({
        createdAt: new Date('2026-06-29T00:00:00.000Z'),
        id: `family-${userId}`,
        revokedAt: null,
        revokeReason: null,
        userId,
      } as TokenFamily);
    }),
    issueAccess: jest.fn((user: Pick<User, 'email' | 'id'>): Promise<string> => {
      return Promise.resolve(`access-${user.id}`);
    }),
    issueRefresh: jest.fn(
      (userId: string, familyId: string): Promise<{ expiresAt: Date; rawToken: string }> => {
        return Promise.resolve({
          expiresAt: new Date('2026-07-13T00:00:00.000Z'),
          rawToken: `refresh-${userId}-${familyId}`,
        });
      },
    ),
  };
  const service = new OAuthService(
    userRepository,
    identityRepository,
    authEventRepository,
    redis as unknown as RedisService,
    provider,
    tokenService as unknown as TokenService,
    createConfigService(),
  );

  return { authEvents, identities, provider, redis, service, tokenService, users };
}

function getStoredState(redis: FakeSessionRedis, state: string) {
  const raw = redis.strings.get(`oauth:state:${state}`);

  if (raw === undefined) {
    throw new Error('missing stored OAuth state');
  }

  return JSON.parse(raw) as { codeVerifier: string; nonce: string; returnTo: string };
}

describe('OAuthService', () => {
  const context = { ip: '127.0.0.1', userAgent: 'jest' };

  it('starts OAuth with single-use state, PKCE S256, nonce, and sanitized returnTo', async () => {
    const { provider, redis, service } = createHarness();

    const result = await service.start({ returnTo: 'http://localhost:3002/sessions?tab=oauth' });
    const url = new URL(result.authorizeUrl);
    const state = url.searchParams.get('state') ?? '';
    const storedState = getStoredState(redis, state);
    const expectedChallenge = createHash('sha256')
      .update(storedState.codeVerifier)
      .digest('base64url');

    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe(expectedChallenge);
    expect(url.searchParams.get('nonce')).toBe(storedState.nonce);
    expect(storedState.returnTo).toBe('http://localhost:3002/sessions?tab=oauth');
    expect(provider.authorizationArgs).toMatchObject({
      codeChallenge: expectedChallenge,
      redirectUri: 'http://localhost:3000/v1/auth/oauth/google/callback',
      state,
    });
  });

  it('falls back to the default return origin for hostile returnTo values', async () => {
    const { redis, service } = createHarness();

    const result = await service.start({ returnTo: 'https://evil.example.com/phish' });
    const state = new URL(result.authorizeUrl).searchParams.get('state') ?? '';

    expect(getStoredState(redis, state).returnTo).toBe('http://localhost:3002');
  });

  it('rejects missing or expired state before creating users, identities, tokens, or events', async () => {
    const { authEvents, identities, service, tokenService, users } = createHarness();

    await expect(
      service.callback({ code: 'code', context, state: 'missing' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(users.rows).toHaveLength(0);
    expect(identities.rows).toHaveLength(0);
    expect(authEvents.rows).toHaveLength(0);
    expect(tokenService.createFamily).not.toHaveBeenCalled();
  });

  it('consumes state once and rejects a replayed callback', async () => {
    const { identities, service, tokenService, users } = createHarness();
    const start = await service.start({});
    const state = new URL(start.authorizeUrl).searchParams.get('state') ?? '';

    await expect(service.callback({ code: 'code', context, state })).resolves.toMatchObject({
      accessToken: 'access-user-1',
      returnTo: 'http://localhost:3002',
    });
    await expect(service.callback({ code: 'code', context, state })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(users.rows).toHaveLength(1);
    expect(identities.rows).toHaveLength(1);
    expect(tokenService.createFamily).toHaveBeenCalledTimes(1);
  });

  it('rejects nonce verification failures before creating users or tokens', async () => {
    const { identities, provider, service, tokenService, users } = createHarness();
    const start = await service.start({});
    const state = new URL(start.authorizeUrl).searchParams.get('state') ?? '';
    provider.verifyError = new UnauthorizedException('bad nonce');

    await expect(service.callback({ code: 'code', context, state })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(users.rows).toHaveLength(0);
    expect(identities.rows).toHaveLength(0);
    expect(tokenService.createFamily).not.toHaveBeenCalled();
  });

  it('creates a new verified Google user with a null password hash and records OAuth audit events', async () => {
    const { authEvents, identities, service, users } = createHarness();
    const start = await service.start({});
    const state = new URL(start.authorizeUrl).searchParams.get('state') ?? '';

    const result = await service.callback({ code: 'code', context, state });

    expect(result.user.email).toBe('google@example.com');
    expect(users.rows).toMatchObject([{ email: 'google@example.com', passwordHash: null }]);
    expect(identities.rows).toMatchObject([
      {
        email: 'google@example.com',
        provider: 'google',
        providerUserId: 'google-sub-1',
        userId: users.rows[0].id,
      },
    ]);
    expect(authEvents.rows.map((event) => event.type)).toEqual(['register', 'oauth_login']);
  });

  it('links a verified Google identity to an existing password user without creating a duplicate user', async () => {
    const { identities, service, users } = createHarness();
    await users.save(
      users.create({
        email: 'google@example.com',
        passwordHash: 'argon2-hash',
      }),
    );
    const start = await service.start({});
    const state = new URL(start.authorizeUrl).searchParams.get('state') ?? '';

    await service.callback({ code: 'code', context, state });

    expect(users.rows).toHaveLength(1);
    expect(users.rows[0].passwordHash).toBe('argon2-hash');
    expect(identities.rows).toMatchObject([
      {
        provider: 'google',
        providerUserId: 'google-sub-1',
        userId: users.rows[0].id,
      },
    ]);
  });

  it('rejects unverified Google emails without creating or linking an account', async () => {
    const { identities, provider, service, tokenService, users } = createHarness();
    provider.profile = {
      email: 'unverified@example.com',
      emailVerified: false,
      providerUserId: 'google-sub-unverified',
    };
    const start = await service.start({});
    const state = new URL(start.authorizeUrl).searchParams.get('state') ?? '';

    await expect(service.callback({ code: 'code', context, state })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(users.rows).toHaveLength(0);
    expect(identities.rows).toHaveLength(0);
    expect(tokenService.createFamily).not.toHaveBeenCalled();
  });

  it('logs in with an existing identity through the existing token core', async () => {
    const { identities, provider, service, tokenService, users } = createHarness();
    const user = await users.save(
      users.create({
        email: 'linked@example.com',
        passwordHash: null,
      }),
    );
    await identities.save(
      identities.create({
        email: 'linked@example.com',
        provider: 'google',
        providerUserId: 'google-sub-1',
        userId: user.id,
      }),
    );
    provider.profile = {
      email: 'unverified-but-already-linked@example.com',
      emailVerified: false,
      providerUserId: 'google-sub-1',
    };
    const start = await service.start({});
    const state = new URL(start.authorizeUrl).searchParams.get('state') ?? '';

    const result = await service.callback({ code: 'code', context, state });

    expect(result.user.id).toBe(user.id);
    expect(tokenService.createFamily).toHaveBeenCalledWith(user.id);
    expect(tokenService.issueAccess).toHaveBeenCalledWith(user);
    expect(tokenService.issueRefresh).toHaveBeenCalledWith(user.id, `family-${user.id}`);
  });
});
