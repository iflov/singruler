import { createHash, randomBytes } from 'node:crypto';

import { Inject, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { parseOriginList } from '../common/utils/origin.util';
import { SESSION_REDIS } from '../infra/redis/redis.constants';
import { RedisService } from '../infra/redis/redis.service';
import type { AuthRequestContext, AuthTokenResponse, AuthUserResponse } from './auth.types';
import { User } from './entities/user.entity';
import { OAUTH_PROVIDER, type OAuthProfile, type OAuthProvider } from './oauth/oauth-provider.port';
import { AuthEventRepository } from './repository/auth-event.repository';
import { OAuthIdentityRepository } from './repository/oauth-identity.repository';
import { UserRepository } from './repository/user.repository';
import { TokenService } from './token.service';

const GOOGLE_PROVIDER = 'google';

interface OAuthStateRecord {
  codeVerifier: string;
  createdAt: string;
  nonce: string;
  returnTo: string;
}

export interface OAuthCallbackResult extends AuthTokenResponse {
  returnTo: string;
}

@Injectable()
export class OAuthService {
  private readonly logger = new Logger(OAuthService.name);

  constructor(
    private readonly users: UserRepository,
    private readonly oauthIdentities: OAuthIdentityRepository,
    private readonly authEvents: AuthEventRepository,
    @Inject(SESSION_REDIS) private readonly sessionRedis: RedisService,
    @Inject(OAUTH_PROVIDER) private readonly provider: OAuthProvider,
    private readonly tokenService: TokenService,
    private readonly configService: ConfigService,
  ) {}

  async start(args: { returnTo?: string }): Promise<{ authorizeUrl: string }> {
    const state = this.randomBase64Url(32);
    const nonce = this.randomBase64Url(16);
    const codeVerifier = this.randomBase64Url(32);
    const codeChallenge = this.buildCodeChallenge(codeVerifier);
    const redirectUri = this.getRedirectUri();
    const returnTo = this.sanitizeReturnTo(args.returnTo);
    const record: OAuthStateRecord = {
      codeVerifier,
      createdAt: new Date().toISOString(),
      nonce,
      returnTo,
    };

    await this.sessionRedis.set(
      this.stateKey(state),
      JSON.stringify(record),
      this.getStateTtlSeconds(),
    );

    return {
      authorizeUrl: this.provider.buildAuthorizationUrl({
        codeChallenge,
        nonce,
        redirectUri,
        state,
      }),
    };
  }

  async callback(args: {
    code?: string;
    context: AuthRequestContext;
    state?: string;
  }): Promise<OAuthCallbackResult> {
    if (args.code === undefined || args.state === undefined) {
      throw new UnauthorizedException('Invalid OAuth callback');
    }

    const record = await this.consumeState(args.state);
    const token = await this.provider.exchangeCode({
      code: args.code,
      codeVerifier: record.codeVerifier,
      redirectUri: this.getRedirectUri(),
    });
    const profile = await this.provider.verifyAndExtract({
      expectedNonce: record.nonce,
      idToken: token.idToken,
    });
    const { isNewUser, user } = await this.resolveUser(profile);
    const family = await this.tokenService.createFamily(user.id);
    const [accessToken, refreshToken] = await Promise.all([
      this.tokenService.issueAccess(user),
      this.tokenService.issueRefresh(user.id, family.id),
    ]);

    if (isNewUser) {
      await this.authEvents.recordBestEffort({
        familyId: family.id,
        ip: args.context.ip,
        type: 'register',
        userAgent: args.context.userAgent,
        userId: user.id,
      });
    }

    await this.authEvents.recordBestEffort({
      familyId: family.id,
      ip: args.context.ip,
      type: 'oauth_login',
      userAgent: args.context.userAgent,
      userId: user.id,
    });

    return {
      accessToken,
      refreshExpiresAt: refreshToken.expiresAt,
      refreshToken: refreshToken.rawToken,
      returnTo: record.returnTo,
      user: this.toUserResponse(user),
    };
  }

  getDefaultReturnTo(): string {
    return (
      this.getAllowedReturnOrigins()[0] ?? this.getAllowedWebOrigins()[0] ?? 'http://localhost:3002'
    );
  }

  buildErrorReturnTo(): string {
    const returnTo = new URL(this.getDefaultReturnTo());
    returnTo.searchParams.set('oauth', 'error');

    return returnTo.toString();
  }

  private async consumeState(state: string): Promise<OAuthStateRecord> {
    const rawRecord = await this.sessionRedis.getDel(this.stateKey(state));

    if (rawRecord === null) {
      throw new UnauthorizedException('Invalid OAuth state');
    }

    try {
      const parsed = JSON.parse(rawRecord) as Partial<OAuthStateRecord>;

      if (
        typeof parsed.codeVerifier !== 'string' ||
        typeof parsed.nonce !== 'string' ||
        typeof parsed.returnTo !== 'string' ||
        typeof parsed.createdAt !== 'string'
      ) {
        throw new Error('Malformed OAuth state');
      }

      return {
        codeVerifier: parsed.codeVerifier,
        createdAt: parsed.createdAt,
        nonce: parsed.nonce,
        returnTo: this.sanitizeReturnTo(parsed.returnTo),
      };
    } catch (error) {
      this.logger.warn({ err: error }, 'Invalid OAuth state payload');
      throw new UnauthorizedException('Invalid OAuth state');
    }
  }

  private async resolveUser(profile: OAuthProfile): Promise<{ isNewUser: boolean; user: User }> {
    const existingIdentity = await this.oauthIdentities.findByProviderUser(
      GOOGLE_PROVIDER,
      profile.providerUserId,
    );

    if (existingIdentity !== null) {
      const user = await this.users.findById(existingIdentity.userId);

      if (user === null) {
        throw new UnauthorizedException('Invalid OAuth identity');
      }

      return { isNewUser: false, user };
    }

    if (!profile.emailVerified) {
      throw new UnauthorizedException('Google email is not verified');
    }

    const email = this.normalizeEmail(profile.email);
    const userResolution = await this.users.findOrCreateOAuthUserByEmail(email);
    const identityResolution = await this.oauthIdentities.createForUserOrFindExisting({
      email,
      provider: GOOGLE_PROVIDER,
      providerUserId: profile.providerUserId,
      userId: userResolution.user.id,
    });

    if (!identityResolution.isNewIdentity) {
      const racedUser = await this.users.findById(identityResolution.identity.userId);

      if (racedUser === null) {
        throw new UnauthorizedException('Invalid OAuth identity');
      }

      return { isNewUser: false, user: racedUser };
    }

    return userResolution;
  }

  private sanitizeReturnTo(returnTo: string | undefined): string {
    if (returnTo === undefined || returnTo === '') {
      return this.getDefaultReturnTo();
    }

    try {
      const parsed = new URL(returnTo);

      if (this.getAllowedReturnOrigins().includes(parsed.origin)) {
        return this.formatReturnTo(parsed);
      }
    } catch {
      return this.getDefaultReturnTo();
    }

    return this.getDefaultReturnTo();
  }

  private getAllowedReturnOrigins(): string[] {
    const configured =
      this.configService.get<string>('OAUTH_ALLOWED_RETURN_ORIGINS') ??
      this.configService.get<string>('WEB_ORIGIN') ??
      'http://localhost:3002';

    return parseOriginList(configured);
  }

  private getAllowedWebOrigins(): string[] {
    return parseOriginList(this.configService.get<string>('WEB_ORIGIN') ?? 'http://localhost:3002');
  }

  private getRedirectUri(): string {
    return (
      this.configService.get<string>('GOOGLE_OAUTH_REDIRECT_URI') ??
      'http://localhost:3000/v1/auth/oauth/google/callback'
    );
  }

  private getStateTtlSeconds(): number {
    return this.configService.get<number>('OAUTH_STATE_TTL_SEC') ?? 600;
  }

  private stateKey(state: string): string {
    return `oauth:state:${state}`;
  }

  private randomBase64Url(byteLength: number): string {
    return randomBytes(byteLength).toString('base64url');
  }

  private buildCodeChallenge(codeVerifier: string): string {
    return createHash('sha256').update(codeVerifier).digest('base64url');
  }

  private normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  private formatReturnTo(returnTo: URL): string {
    if (returnTo.pathname === '/' && returnTo.search === '' && returnTo.hash === '') {
      return returnTo.origin;
    }

    return returnTo.toString();
  }

  private toUserResponse(user: User): AuthUserResponse {
    return {
      createdAt: user.createdAt.toISOString(),
      email: user.email,
      id: user.id,
    };
  }
}
