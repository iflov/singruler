import type { Repository } from 'typeorm';

import type { OAuthIdentity } from '../entities/oauth-identity.entity';
import { OAuthIdentityRepository } from './oauth-identity.repository';

function uniqueViolation(constraint: string): Error & {
  driverError: { code: string; constraint: string };
} {
  return Object.assign(new Error('unique violation'), {
    driverError: {
      code: '23505',
      constraint,
    },
  });
}

class FakeOAuthIdentityTypeOrmRepository {
  private readonly rows: OAuthIdentity[] = [];
  private nextSaveFailure: { error: Error; racedIdentity: OAuthIdentity } | null = null;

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
    if (this.nextSaveFailure !== null) {
      const { error, racedIdentity } = this.nextSaveFailure;
      this.nextSaveFailure = null;
      this.rows.push(racedIdentity);
      return Promise.reject(error);
    }

    const identity = {
      ...value,
      createdAt: value.createdAt ?? new Date('2026-06-29T00:00:00.000Z'),
      id: value.id ?? `identity-${this.rows.length + 1}`,
    } as OAuthIdentity;

    this.rows.push(identity);
    return Promise.resolve(identity);
  }

  failNextSave(error: Error, racedIdentity: OAuthIdentity): void {
    this.nextSaveFailure = { error, racedIdentity };
  }
}

describe('OAuthIdentityRepository', () => {
  it('recovers identity creation only for the expected provider-user unique race', async () => {
    const identities = new FakeOAuthIdentityTypeOrmRepository();
    const repository = new OAuthIdentityRepository(
      identities as unknown as Repository<OAuthIdentity>,
    );
    const racedIdentity = {
      createdAt: new Date('2026-06-29T00:00:00.000Z'),
      email: 'google@example.com',
      id: 'identity-raced',
      provider: 'google',
      providerUserId: 'google-sub-1',
      userId: 'user-raced',
    } satisfies OAuthIdentity;

    identities.failNextSave(
      uniqueViolation('oauth_identities_provider_user_unique'),
      racedIdentity,
    );

    await expect(
      repository.createForUserOrFindExisting({
        email: 'google@example.com',
        provider: 'google',
        providerUserId: 'google-sub-1',
        userId: 'user-1',
      }),
    ).resolves.toEqual({
      identity: racedIdentity,
      isNewIdentity: false,
    });
  });

  it('does not mask unrelated persistence failures during identity creation', async () => {
    const identities = new FakeOAuthIdentityTypeOrmRepository();
    const repository = new OAuthIdentityRepository(
      identities as unknown as Repository<OAuthIdentity>,
    );
    const error = uniqueViolation('some_other_unique_constraint');

    identities.failNextSave(error, {
      createdAt: new Date('2026-06-29T00:00:00.000Z'),
      email: 'google@example.com',
      id: 'identity-existing',
      provider: 'google',
      providerUserId: 'google-sub-1',
      userId: 'user-existing',
    } satisfies OAuthIdentity);

    await expect(
      repository.createForUserOrFindExisting({
        email: 'google@example.com',
        provider: 'google',
        providerUserId: 'google-sub-1',
        userId: 'user-1',
      }),
    ).rejects.toBe(error);
  });
});
