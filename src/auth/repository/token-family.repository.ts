import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { TokenFamily } from '../entities/token-family.entity';

@Injectable()
export class TokenFamilyRepository {
  constructor(
    @InjectRepository(TokenFamily)
    private readonly tokenFamilies: Repository<TokenFamily>,
  ) {}

  createForUser(userId: string): Promise<TokenFamily> {
    return this.tokenFamilies.save(
      this.tokenFamilies.create({
        userId,
      }),
    );
  }

  findById(id: string): Promise<TokenFamily | null> {
    return this.tokenFamilies.findOne({ where: { id } });
  }

  async markRevoked(family: TokenFamily, reason: string): Promise<TokenFamily> {
    family.revokedAt = new Date();
    family.revokeReason = reason;

    return this.tokenFamilies.save(family);
  }
}
