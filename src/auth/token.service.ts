import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';

import { SESSION_REDIS } from '../infra/redis/redis.constants';
import { RedisService } from '../infra/redis/redis.service';
import { AuthEvent } from './entities/auth-event.entity';
import { TokenFamily } from './entities/token-family.entity';
import { User } from './entities/user.entity';

interface RefreshTokenRecord {
  exp: number;
  familyId: string;
  rotatedFrom: string | null;
  secretHash: string;
  used: boolean;
  userId: string;
}

interface IssuedRefreshToken {
  expiresAt: Date;
  familyId: string;
  rawToken: string;
  tokenId: string;
}

interface RotatedRefreshToken {
  familyId: string;
  refreshToken: IssuedRefreshToken;
  userId: string;
}

interface ParsedRefreshToken {
  familyId: string;
  secret: string;
  tokenId: string;
}

@Injectable()
export class TokenService {
  private readonly logger = new Logger(TokenService.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    @Inject(SESSION_REDIS) private readonly sessionRedis: RedisService,
    @InjectRepository(TokenFamily)
    private readonly tokenFamilies: Repository<TokenFamily>,
    @InjectRepository(AuthEvent)
    private readonly authEvents: Repository<AuthEvent>,
  ) {}

  async createFamily(userId: string): Promise<TokenFamily> {
    return this.tokenFamilies.save(
      this.tokenFamilies.create({
        userId,
      }),
    );
  }

  async issueAccess(user: Pick<User, 'email' | 'id'>): Promise<string> {
    return this.jwtService.signAsync({
      email: user.email,
      sub: user.id,
    });
  }

  async issueRefresh(
    userId: string,
    familyId: string,
    rotatedFrom: string | null = null,
  ): Promise<IssuedRefreshToken> {
    const tokenId = randomUUID();
    const secret = randomBytes(32).toString('base64url');
    const ttlSeconds = this.getRefreshTtlSeconds();
    const expiresAt = new Date(Date.now() + ttlSeconds * 1_000);
    const record: RefreshTokenRecord = {
      exp: Math.floor(expiresAt.getTime() / 1_000),
      familyId,
      rotatedFrom,
      secretHash: this.hashRefreshSecret(secret),
      used: false,
      userId,
    };

    await this.sessionRedis.set(this.refreshKey(tokenId), JSON.stringify(record), ttlSeconds);
    await this.sessionRedis.sAdd(this.familyKey(familyId), tokenId);
    await this.sessionRedis.expire(this.familyKey(familyId), ttlSeconds);

    return {
      expiresAt,
      familyId,
      rawToken: `${familyId}.${tokenId}.${secret}`,
      tokenId,
    };
  }

  async rotate(rawRefresh: string): Promise<RotatedRefreshToken> {
    const parsed = this.parseRefreshToken(rawRefresh);
    const record = await this.readRefreshRecord(parsed.tokenId);

    if (record === null) {
      await this.revokeFamily(parsed.familyId, 'refresh_reuse');
      throw new UnauthorizedException('Invalid refresh token');
    }

    if (
      record.familyId !== parsed.familyId ||
      this.hashRefreshSecret(parsed.secret) !== record.secretHash
    ) {
      await this.revokeFamily(record.familyId, 'refresh_reuse');
      throw new UnauthorizedException('Invalid refresh token');
    }

    if (record.used) {
      await this.revokeFamily(record.familyId, 'refresh_reuse');
      throw new UnauthorizedException('Invalid refresh token');
    }

    const family = await this.tokenFamilies.findOne({ where: { id: record.familyId } });

    if (family === null || family.revokedAt !== null) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const refreshToken = await this.issueRefresh(record.userId, record.familyId, parsed.tokenId);
    await this.markRefreshUsed(parsed.tokenId, record);
    await this.recordRotateEvent(record.userId, record.familyId);

    return {
      familyId: record.familyId,
      refreshToken,
      userId: record.userId,
    };
  }

  async revokeRawRefresh(rawRefresh: string, reason: string): Promise<void> {
    const parsed = this.parseRefreshToken(rawRefresh);
    await this.revokeFamily(parsed.familyId, reason);
  }

  async revokeFamily(familyId: string, reason: string): Promise<void> {
    const family = await this.tokenFamilies.findOne({ where: { id: familyId } });

    if (family === null) {
      return;
    }

    if (family.revokedAt === null) {
      family.revokedAt = new Date();
      family.revokeReason = reason;
      await this.tokenFamilies.save(family);
    }

    await this.authEvents.insert(
      this.authEvents.create({
        familyId,
        ip: null,
        type: 'revoke',
        userAgent: null,
        userId: family.userId,
      }),
    );

    await this.deleteFamilyRefreshTokens(familyId);
  }

  private async deleteFamilyRefreshTokens(familyId: string): Promise<void> {
    try {
      const tokenIds = await this.sessionRedis.sMembers(this.familyKey(familyId));
      const keys = tokenIds.map((tokenId) => this.refreshKey(tokenId));
      await this.sessionRedis.del(...keys, this.familyKey(familyId));
    } catch (error) {
      this.logger.warn(
        { err: error, familyId },
        'Failed to delete revoked refresh token family from Redis',
      );
    }
  }

  private async markRefreshUsed(tokenId: string, record: RefreshTokenRecord): Promise<void> {
    const ttlSeconds = Math.max(1, record.exp - Math.floor(Date.now() / 1_000));
    await this.sessionRedis.set(
      this.refreshKey(tokenId),
      JSON.stringify({
        ...record,
        used: true,
      } satisfies RefreshTokenRecord),
      ttlSeconds,
    );
  }

  private async readRefreshRecord(tokenId: string): Promise<RefreshTokenRecord | null> {
    const rawRecord = await this.sessionRedis.get(this.refreshKey(tokenId));

    if (rawRecord === null) {
      return null;
    }

    const parsed = JSON.parse(rawRecord) as Partial<RefreshTokenRecord>;

    if (
      typeof parsed.exp !== 'number' ||
      typeof parsed.familyId !== 'string' ||
      typeof parsed.secretHash !== 'string' ||
      typeof parsed.used !== 'boolean' ||
      typeof parsed.userId !== 'string'
    ) {
      return null;
    }

    return {
      exp: parsed.exp,
      familyId: parsed.familyId,
      rotatedFrom: typeof parsed.rotatedFrom === 'string' ? parsed.rotatedFrom : null,
      secretHash: parsed.secretHash,
      used: parsed.used,
      userId: parsed.userId,
    };
  }

  private async recordRotateEvent(userId: string, familyId: string): Promise<void> {
    try {
      await this.authEvents.insert(
        this.authEvents.create({
          familyId,
          ip: null,
          type: 'rotate',
          userAgent: null,
          userId,
        }),
      );
    } catch (error) {
      this.logger.warn({ err: error, familyId, userId }, 'Failed to write rotate auth event');
    }
  }

  private parseRefreshToken(rawRefresh: string): ParsedRefreshToken {
    const [familyId, tokenId, secret, ...rest] = rawRefresh.split('.');

    if (
      familyId === undefined ||
      tokenId === undefined ||
      secret === undefined ||
      rest.length > 0 ||
      familyId === '' ||
      tokenId === '' ||
      secret === ''
    ) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    return { familyId, secret, tokenId };
  }

  private refreshKey(tokenId: string): string {
    return `refresh:${tokenId}`;
  }

  private familyKey(familyId: string): string {
    return `family:${familyId}`;
  }

  private getRefreshTtlSeconds(): number {
    return (this.configService.get<number>('JWT_REFRESH_TTL_DAYS') ?? 14) * 24 * 60 * 60;
  }

  private hashRefreshSecret(secret: string): string {
    return createHash('sha256').update(secret).digest('base64url');
  }
}
