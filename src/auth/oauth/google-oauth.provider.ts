import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';

import type {
  OAuthAuthorizationUrlArgs,
  OAuthCodeExchangeArgs,
  OAuthIdTokenVerificationArgs,
  OAuthProfile,
  OAuthProvider,
} from './oauth-provider.port';

interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

interface GoogleTokenResponse {
  tokens: {
    id_token?: string | null;
  };
}

interface GoogleLoginTicket {
  getPayload(): GoogleTokenPayload | undefined;
}

interface GoogleTokenPayload {
  email?: string;
  email_verified?: boolean;
  nonce?: string;
  sub?: string;
}

@Injectable()
export class GoogleOAuthProvider implements OAuthProvider {
  private readonly logger = new Logger(GoogleOAuthProvider.name);

  constructor(private readonly configService: ConfigService) {}

  buildAuthorizationUrl(args: OAuthAuthorizationUrlArgs): string {
    const { clientId, clientSecret } = this.getConfig();
    const client = new OAuth2Client(clientId, clientSecret, args.redirectUri);

    return client.generateAuthUrl({
      client_id: clientId,
      code_challenge: args.codeChallenge,
      code_challenge_method: CodeChallengeMethod.S256,
      nonce: args.nonce,
      redirect_uri: args.redirectUri,
      response_type: 'code',
      scope: ['openid', 'email', 'profile'],
      state: args.state,
    });
  }

  async exchangeCode(args: OAuthCodeExchangeArgs): Promise<{ idToken: string }> {
    const { clientId, clientSecret, redirectUri } = this.getConfig();
    const client = new OAuth2Client(clientId, clientSecret, redirectUri);
    const { tokens } = await this.exchangeGoogleCode(client, args);

    if (tokens.id_token === undefined || tokens.id_token === null) {
      throw new UnauthorizedException('Missing Google ID token');
    }

    return { idToken: tokens.id_token };
  }

  async verifyAndExtract(args: OAuthIdTokenVerificationArgs): Promise<OAuthProfile> {
    const { clientId, clientSecret, redirectUri } = this.getConfig();
    const client = new OAuth2Client(clientId, clientSecret, redirectUri);
    const ticket = await this.verifyGoogleIdToken(client, args.idToken, clientId);
    const payload = ticket.getPayload();

    if (payload === undefined || payload.nonce !== args.expectedNonce) {
      throw new UnauthorizedException('Invalid Google ID token');
    }

    if (payload.sub === undefined || payload.email === undefined) {
      throw new UnauthorizedException('Incomplete Google profile');
    }

    return {
      email: payload.email,
      emailVerified: payload.email_verified === true,
      providerUserId: payload.sub,
    };
  }

  private getConfig(): GoogleOAuthConfig {
    const clientId = this.configService.get<string>('GOOGLE_OAUTH_CLIENT_ID') ?? '';
    const clientSecret = this.configService.get<string>('GOOGLE_OAUTH_CLIENT_SECRET') ?? '';
    const redirectUri =
      this.configService.get<string>('GOOGLE_OAUTH_REDIRECT_URI') ??
      'http://localhost:3000/v1/auth/oauth/google/callback';

    if (clientId === '' || clientSecret === '') {
      throw new ServiceUnavailableException('Google OAuth is not configured');
    }

    return {
      clientId,
      clientSecret,
      redirectUri,
    };
  }

  private async exchangeGoogleCode(
    client: OAuth2Client,
    args: OAuthCodeExchangeArgs,
  ): Promise<GoogleTokenResponse> {
    try {
      return await client.getToken({
        code: args.code,
        codeVerifier: args.codeVerifier,
        redirect_uri: args.redirectUri,
      });
    } catch (error) {
      this.logAuthFailure(error, 'Google OAuth code exchange failed');
      throw new UnauthorizedException('Invalid Google OAuth code');
    }
  }

  private async verifyGoogleIdToken(
    client: OAuth2Client,
    idToken: string,
    audience: string,
  ): Promise<GoogleLoginTicket> {
    try {
      return await client.verifyIdToken({
        audience,
        idToken,
      });
    } catch (error) {
      this.logAuthFailure(error, 'Google ID token verification failed');
      throw new UnauthorizedException('Invalid Google ID token');
    }
  }

  private logAuthFailure(error: unknown, message: string): void {
    this.logger.warn(
      {
        errorName: error instanceof Error ? error.name : typeof error,
      },
      message,
    );
  }
}
