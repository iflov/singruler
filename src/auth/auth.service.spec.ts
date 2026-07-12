import { ConflictException, UnauthorizedException } from '@nestjs/common';

import { AuthService } from './auth.service';
import type { User } from './entities/user.entity';
import type { PasswordService } from './password.service';
import type { AuthEventRepository } from './repository/auth-event.repository';
import type { UserRepository } from './repository/user.repository';
import type { TokenService } from './token.service';

const USER: User = {
  createdAt: new Date('2026-07-01T00:00:00.000Z'),
  email: 'user@example.com',
  id: 'user-1',
  passwordHash: 'password-hash',
  updatedAt: new Date('2026-07-01T00:00:00.000Z'),
};

function createHarness() {
  const users = {
    createWithPasswordHash: jest.fn((email: string, passwordHash: string | null) => ({
      ...USER,
      email,
      passwordHash,
    })),
    findByEmail: jest.fn<Promise<User | null>, [string]>(),
    findById: jest.fn<Promise<User | null>, [string]>(),
    save: jest.fn((user: User) => Promise.resolve(user)),
  };
  const authEvents = {
    recordBestEffort: jest.fn().mockResolvedValue(undefined),
  };
  const passwordService = {
    hash: jest.fn().mockResolvedValue('new-password-hash'),
    verify: jest.fn().mockResolvedValue(true),
  };
  const tokenService = {
    createFamily: jest.fn().mockResolvedValue({ id: 'family-1' }),
    issueAccess: jest.fn().mockResolvedValue('access-token'),
    issueRefresh: jest.fn().mockResolvedValue({
      expiresAt: new Date('2026-07-15T00:00:00.000Z'),
      rawToken: 'refresh-token',
    }),
    revokeRawRefresh: jest.fn().mockResolvedValue(undefined),
    rotate: jest.fn().mockResolvedValue({
      refreshToken: {
        expiresAt: new Date('2026-07-15T00:00:00.000Z'),
        rawToken: 'rotated-refresh-token',
      },
      userId: 'user-1',
    }),
  };
  const service = new AuthService(
    users as unknown as UserRepository,
    authEvents as unknown as AuthEventRepository,
    passwordService as unknown as PasswordService,
    tokenService as unknown as TokenService,
  );

  return { authEvents, passwordService, service, tokenService, users };
}

describe('AuthService', () => {
  it('normalizes registration email, hashes the password, and records request context', async () => {
    const { authEvents, passwordService, service, tokenService, users } = createHarness();
    users.findByEmail.mockResolvedValue(null);

    await expect(
      service.register(
        { email: '  USER@Example.COM ', password: 'secret-password' },
        { ip: '127.0.0.1', userAgent: 'test-agent' },
      ),
    ).resolves.toEqual({
      user: {
        createdAt: '2026-07-01T00:00:00.000Z',
        email: 'user@example.com',
        id: 'user-1',
      },
    });
    expect(users.findByEmail).toHaveBeenCalledWith('user@example.com');
    expect(passwordService.hash).toHaveBeenCalledWith('secret-password');
    expect(users.createWithPasswordHash).toHaveBeenCalledWith(
      'user@example.com',
      'new-password-hash',
    );
    expect(tokenService.createFamily).toHaveBeenCalledWith('user-1');
    expect(authEvents.recordBestEffort).toHaveBeenCalledWith({
      familyId: 'family-1',
      ip: '127.0.0.1',
      type: 'register',
      userAgent: 'test-agent',
      userId: 'user-1',
    });
  });

  it('rejects duplicate registration before hashing or writing', async () => {
    const { passwordService, service, tokenService, users } = createHarness();
    users.findByEmail.mockResolvedValue(USER);

    await expect(
      service.register({ email: 'USER@example.com', password: 'secret-password' }),
    ).rejects.toThrow(ConflictException);
    expect(passwordService.hash).not.toHaveBeenCalled();
    expect(users.save).not.toHaveBeenCalled();
    expect(tokenService.createFamily).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown account', null],
    ['OAuth-only account', { ...USER, passwordHash: null }],
  ])('returns the same login error for an %s', async (_label, foundUser) => {
    const { passwordService, service, users } = createHarness();
    users.findByEmail.mockResolvedValue(foundUser);

    await expect(service.login({ email: 'user@example.com', password: 'wrong' })).rejects.toThrow(
      new UnauthorizedException('Invalid email or password'),
    );
    expect(passwordService.verify).not.toHaveBeenCalled();
  });

  it('rejects an incorrect password without issuing tokens', async () => {
    const { passwordService, service, tokenService, users } = createHarness();
    users.findByEmail.mockResolvedValue(USER);
    passwordService.verify.mockResolvedValue(false);

    await expect(service.login({ email: 'user@example.com', password: 'wrong' })).rejects.toThrow(
      UnauthorizedException,
    );
    expect(tokenService.createFamily).not.toHaveBeenCalled();
    expect(tokenService.issueAccess).not.toHaveBeenCalled();
  });

  it('issues access and refresh tokens only after password verification', async () => {
    const { authEvents, service, tokenService, users } = createHarness();
    users.findByEmail.mockResolvedValue(USER);

    await expect(
      service.login(
        { email: ' USER@example.com ', password: 'correct' },
        { ip: '127.0.0.1', userAgent: 'browser' },
      ),
    ).resolves.toEqual({
      accessToken: 'access-token',
      refreshExpiresAt: new Date('2026-07-15T00:00:00.000Z'),
      refreshToken: 'refresh-token',
      user: {
        createdAt: '2026-07-01T00:00:00.000Z',
        email: 'user@example.com',
        id: 'user-1',
      },
    });
    expect(tokenService.issueAccess).toHaveBeenCalledWith(USER);
    expect(tokenService.issueRefresh).toHaveBeenCalledWith('user-1', 'family-1');
    expect(authEvents.recordBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'login', userId: 'user-1' }),
    );
  });

  it('rejects refresh tokens whose user was deleted after rotation', async () => {
    const { service, tokenService, users } = createHarness();
    users.findById.mockResolvedValue(null);

    await expect(service.refresh('raw-refresh')).rejects.toThrow(UnauthorizedException);
    expect(tokenService.rotate).toHaveBeenCalledWith('raw-refresh');
    expect(tokenService.issueAccess).not.toHaveBeenCalled();
  });

  it('rotates refresh tokens, supports logout, and resolves the current user', async () => {
    const { service, tokenService, users } = createHarness();
    users.findById.mockResolvedValue(USER);

    await expect(service.refresh('raw-refresh')).resolves.toEqual(
      expect.objectContaining({
        accessToken: 'access-token',
        refreshToken: 'rotated-refresh-token',
      }),
    );
    await expect(service.logout('rotated-refresh-token')).resolves.toEqual({ loggedOut: true });
    await expect(service.me('user-1')).resolves.toEqual({
      user: {
        createdAt: '2026-07-01T00:00:00.000Z',
        email: 'user@example.com',
        id: 'user-1',
      },
    });
    expect(tokenService.revokeRawRefresh).toHaveBeenCalledWith('rotated-refresh-token', 'logout');
  });

  it('rejects an access token whose user no longer exists', async () => {
    const { service, users } = createHarness();
    users.findById.mockResolvedValue(null);

    await expect(service.me('deleted-user')).rejects.toThrow(
      new UnauthorizedException('Invalid access token'),
    );
  });
});
