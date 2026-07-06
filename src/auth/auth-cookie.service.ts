import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';

import { parseOriginList } from '../common/utils/origin.util';

type RefreshCookieSameSite = 'lax' | 'none';

@Injectable()
export class AuthCookieService {
  constructor(private readonly configService: ConfigService) {}

  getRefreshCookie(request: Request): string {
    const cookies = request.cookies as unknown as Record<string, string | undefined> | undefined;
    const refreshToken = cookies?.[this.getRefreshCookieName()];

    if (refreshToken === undefined || refreshToken === '') {
      throw new UnauthorizedException('Missing refresh token');
    }

    return refreshToken;
  }

  setRefreshCookie(response: Response, refreshToken: string, expiresAt: Date): void {
    response.cookie(this.getRefreshCookieName(), refreshToken, {
      expires: expiresAt,
      httpOnly: true,
      sameSite: this.getRefreshCookieSameSite(),
      secure: this.getRefreshCookieSecure(),
    });
  }

  clearRefreshCookie(response: Response): void {
    response.clearCookie(this.getRefreshCookieName(), {
      httpOnly: true,
      sameSite: this.getRefreshCookieSameSite(),
      secure: this.getRefreshCookieSecure(),
    });
  }

  assertAllowedCookieRequestOrigin(request: Request): void {
    const requestOrigin = request.get('origin') ?? this.getRefererOrigin(request.get('referer'));

    if (requestOrigin === null) {
      return;
    }

    if (!this.getAllowedWebOrigins().includes(requestOrigin)) {
      throw new ForbiddenException('Invalid auth origin');
    }
  }

  getAllowedWebOrigins(): string[] {
    return parseOriginList(this.configService.get<string>('WEB_ORIGIN') ?? 'http://localhost:3002');
  }

  private getRefreshCookieName(): string {
    return this.configService.get<string>('REFRESH_COOKIE_NAME') ?? 'rt';
  }

  private getRefererOrigin(referer: string | undefined): string | null {
    if (referer === undefined || referer === '') {
      return null;
    }

    try {
      return new URL(referer).origin;
    } catch {
      throw new ForbiddenException('Invalid auth origin');
    }
  }

  private getRefreshCookieSameSite(): RefreshCookieSameSite {
    return this.configService.get<RefreshCookieSameSite>('COOKIE_SAMESITE') ?? 'lax';
  }

  private getRefreshCookieSecure(): boolean {
    return this.configService.get<boolean>('COOKIE_SECURE') ?? false;
  }
}
