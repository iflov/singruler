import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { OAuthIdentity } from '../entities/oauth-identity.entity';
import { isPostgresUniqueViolation } from './typeorm-error.util';

const OAUTH_IDENTITIES_PROVIDER_USER_UNIQUE = 'oauth_identities_provider_user_unique';

interface CreateOAuthIdentityInput {
  email: string;
  provider: string;
  providerUserId: string;
  userId: string;
}

@Injectable()
export class OAuthIdentityRepository {
  constructor(
    @InjectRepository(OAuthIdentity)
    private readonly oauthIdentities: Repository<OAuthIdentity>,
  ) {}

  findByProviderUser(provider: string, providerUserId: string): Promise<OAuthIdentity | null> {
    return this.oauthIdentities.findOne({
      where: {
        provider,
        providerUserId,
      },
    });
  }

  async createForUserOrFindExisting(
    input: CreateOAuthIdentityInput,
  ): Promise<{ identity: OAuthIdentity; isNewIdentity: boolean }> {
    try {
      const identity = await this.oauthIdentities.save(
        this.oauthIdentities.create({
          email: input.email,
          provider: input.provider,
          providerUserId: input.providerUserId,
          userId: input.userId,
        }),
      );

      return { identity, isNewIdentity: true };
    } catch (error) {
      if (!isPostgresUniqueViolation(error, OAUTH_IDENTITIES_PROVIDER_USER_UNIQUE)) {
        throw error;
      }

      const existingIdentity = await this.findByProviderUser(input.provider, input.providerUserId);

      if (existingIdentity === null) {
        throw error;
      }

      return { identity: existingIdentity, isNewIdentity: false };
    }
  }
}
