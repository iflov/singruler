export const OAUTH_PROVIDER = Symbol('OAUTH_PROVIDER');

export interface OAuthAuthorizationUrlArgs {
  codeChallenge: string;
  nonce: string;
  redirectUri: string;
  state: string;
}

export interface OAuthCodeExchangeArgs {
  code: string;
  codeVerifier: string;
  redirectUri: string;
}

export interface OAuthIdTokenVerificationArgs {
  expectedNonce: string;
  idToken: string;
}

export interface OAuthProfile {
  email: string;
  emailVerified: boolean;
  providerUserId: string;
}

export interface OAuthProvider {
  buildAuthorizationUrl(args: OAuthAuthorizationUrlArgs): string;
  exchangeCode(args: OAuthCodeExchangeArgs): Promise<{ idToken: string }>;
  verifyAndExtract(args: OAuthIdTokenVerificationArgs): Promise<OAuthProfile>;
}
