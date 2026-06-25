export interface AuthRequestContext {
  ip: string | null;
  userAgent: string | null;
}

export interface AuthUserResponse {
  createdAt: string;
  email: string;
  id: string;
}

export interface AuthTokenResponse {
  accessToken: string;
  refreshExpiresAt: Date;
  refreshToken: string;
  user: AuthUserResponse;
}

export interface JwtPrincipal {
  email: string;
  userId: string;
}
