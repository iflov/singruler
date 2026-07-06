import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { TokenPayload } from 'google-auth-library/build/src/auth/loginticket';

const mockGenerateAuthUrl = jest.fn();
const mockGetToken = jest.fn();
const mockGetPayload = jest.fn();
const mockVerifyIdToken = jest.fn();
const mockOAuth2Client = jest.fn(() => ({
  generateAuthUrl: mockGenerateAuthUrl,
  getToken: mockGetToken,
  verifyIdToken: mockVerifyIdToken,
}));

jest.mock('google-auth-library', () => ({
  CodeChallengeMethod: {
    S256: 'S256',
  },
  OAuth2Client: mockOAuth2Client,
}));

import { GoogleOAuthProvider } from './google-oauth.provider';

function createConfigService(values: Record<string, string> = {}): ConfigService {
  return {
    get: <T>(key: string): T | undefined => {
      const defaults: Record<string, string> = {
        GOOGLE_OAUTH_CLIENT_ID: 'client-id',
        GOOGLE_OAUTH_CLIENT_SECRET: 'client-secret',
        GOOGLE_OAUTH_REDIRECT_URI: 'https://api.example.com/v1/auth/oauth/google/callback',
      };

      return { ...defaults, ...values }[key] as T | undefined;
    },
  } as ConfigService;
}

function createProvider(values?: Record<string, string>) {
  return new GoogleOAuthProvider(createConfigService(values));
}

describe('GoogleOAuthProvider', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGenerateAuthUrl.mockReturnValue('https://accounts.google.com/o/oauth2/v2/auth?ok=1');
    mockGetToken.mockResolvedValue({ tokens: { id_token: 'id-token' } });
    mockGetPayload.mockReturnValue({
      aud: 'client-id',
      email: 'Google@Example.com',
      email_verified: true,
      exp: 1_800_000_000,
      iat: 1_700_000_000,
      iss: 'https://accounts.google.com',
      nonce: 'expected-nonce',
      sub: 'google-sub',
    } satisfies TokenPayload);
    mockVerifyIdToken.mockResolvedValue({ getPayload: mockGetPayload });
  });

  it('builds the Google authorization URL with PKCE S256, state, nonce, redirect URI, and scopes', () => {
    const provider = createProvider();

    const url = provider.buildAuthorizationUrl({
      codeChallenge: 'challenge',
      nonce: 'nonce',
      redirectUri: 'https://api.example.com/v1/auth/oauth/google/callback',
      state: 'state',
    });

    expect(url).toBe('https://accounts.google.com/o/oauth2/v2/auth?ok=1');
    expect(mockOAuth2Client).toHaveBeenCalledWith(
      'client-id',
      'client-secret',
      'https://api.example.com/v1/auth/oauth/google/callback',
    );
    expect(mockGenerateAuthUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        code_challenge: 'challenge',
        code_challenge_method: 'S256',
        nonce: 'nonce',
        redirect_uri: 'https://api.example.com/v1/auth/oauth/google/callback',
        response_type: 'code',
        scope: ['openid', 'email', 'profile'],
        state: 'state',
      }),
    );
  });

  it('exchanges an authorization code with the stored PKCE verifier and exact redirect URI', async () => {
    const provider = createProvider();

    await expect(
      provider.exchangeCode({
        code: 'code',
        codeVerifier: 'verifier',
        redirectUri: 'https://api.example.com/v1/auth/oauth/google/callback',
      }),
    ).resolves.toEqual({ idToken: 'id-token' });

    expect(mockGetToken).toHaveBeenCalledWith({
      code: 'code',
      codeVerifier: 'verifier',
      redirect_uri: 'https://api.example.com/v1/auth/oauth/google/callback',
    });
  });

  it('rejects token exchanges that do not return an ID token', async () => {
    mockGetToken.mockResolvedValue({ tokens: {} });
    const provider = createProvider();

    await expect(
      provider.exchangeCode({
        code: 'code',
        codeVerifier: 'verifier',
        redirectUri: 'https://api.example.com/v1/auth/oauth/google/callback',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('extracts the verified Google profile and checks nonce separately', async () => {
    const provider = createProvider();

    await expect(
      provider.verifyAndExtract({
        expectedNonce: 'expected-nonce',
        idToken: 'id-token',
      }),
    ).resolves.toEqual({
      email: 'Google@Example.com',
      emailVerified: true,
      providerUserId: 'google-sub',
    });
    expect(mockVerifyIdToken).toHaveBeenCalledWith({
      audience: 'client-id',
      idToken: 'id-token',
    });
  });

  it('converts Google code exchange failures to controlled auth failures', async () => {
    mockGetToken.mockRejectedValue(new Error('invalid code'));
    const provider = createProvider();

    await expect(
      provider.exchangeCode({
        code: 'bad-code',
        codeVerifier: 'verifier',
        redirectUri: 'https://api.example.com/v1/auth/oauth/google/callback',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('converts Google library verification failures to controlled auth failures', async () => {
    mockVerifyIdToken.mockRejectedValue(new Error('invalid token'));
    const provider = createProvider();

    await expect(
      provider.verifyAndExtract({
        expectedNonce: 'expected-nonce',
        idToken: 'id-token',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects nonce mismatches after library token verification', async () => {
    const provider = createProvider();

    await expect(
      provider.verifyAndExtract({
        expectedNonce: 'different-nonce',
        idToken: 'id-token',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('fails closed when Google OAuth client credentials are not configured', () => {
    const provider = createProvider({
      GOOGLE_OAUTH_CLIENT_ID: '',
      GOOGLE_OAUTH_CLIENT_SECRET: '',
    });

    expect(() =>
      provider.buildAuthorizationUrl({
        codeChallenge: 'challenge',
        nonce: 'nonce',
        redirectUri: 'https://api.example.com/v1/auth/oauth/google/callback',
        state: 'state',
      }),
    ).toThrow(ServiceUnavailableException);
  });
});
