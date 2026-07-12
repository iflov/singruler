import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';

import { AuthCookieService } from './auth-cookie.service';

function createHarness(values: Record<string, unknown> = {}) {
  const configService = {
    get: <T>(key: string): T | undefined => values[key] as T | undefined,
  } as ConfigService;
  return new AuthCookieService(configService);
}

function createRequest(
  cookies: Record<string, string | undefined> | undefined,
  headers: Record<string, string | undefined> = {},
): Request {
  return {
    cookies,
    get: (name: string) => headers[name.toLowerCase()],
  } as unknown as Request;
}

describe('AuthCookieService', () => {
  it('reads only the configured refresh cookie and rejects missing values', () => {
    const service = createHarness({ REFRESH_COOKIE_NAME: 'refresh' });

    expect(service.getRefreshCookie(createRequest({ refresh: 'token' }))).toBe('token');
    expect(() => service.getRefreshCookie(createRequest({ rt: 'wrong-cookie' }))).toThrow(
      UnauthorizedException,
    );
    expect(() => service.getRefreshCookie(createRequest({ refresh: '' }))).toThrow(
      UnauthorizedException,
    );
  });

  it('sets and clears hardened cookies from configuration', () => {
    const service = createHarness({
      COOKIE_SAMESITE: 'none',
      COOKIE_SECURE: true,
      REFRESH_COOKIE_NAME: 'refresh',
    });
    const response = {
      clearCookie: jest.fn(),
      cookie: jest.fn(),
    } as unknown as Response;
    const expiresAt = new Date('2026-07-15T00:00:00.000Z');

    service.setRefreshCookie(response, 'token', expiresAt);
    service.clearRefreshCookie(response);

    expect(response.cookie).toHaveBeenCalledWith('refresh', 'token', {
      expires: expiresAt,
      httpOnly: true,
      sameSite: 'none',
      secure: true,
    });
    expect(response.clearCookie).toHaveBeenCalledWith('refresh', {
      httpOnly: true,
      sameSite: 'none',
      secure: true,
    });
  });

  it.each([
    ['origin header', { origin: 'https://app.example.com' }],
    ['referer fallback', { referer: 'https://app.example.com/account?tab=security' }],
  ])('accepts an allowed %s', (_label, headers) => {
    const service = createHarness({
      WEB_ORIGIN: 'https://app.example.com,https://backup.example.com',
    });

    expect(() =>
      service.assertAllowedCookieRequestOrigin(createRequest({}, headers)),
    ).not.toThrow();
  });

  it('rejects cross-origin and malformed referer requests', () => {
    const service = createHarness({ WEB_ORIGIN: 'https://app.example.com' });

    expect(() =>
      service.assertAllowedCookieRequestOrigin(
        createRequest({}, { origin: 'https://attacker.example.com' }),
      ),
    ).toThrow(new ForbiddenException('Invalid auth origin'));
    expect(() =>
      service.assertAllowedCookieRequestOrigin(createRequest({}, { referer: 'not a URL' })),
    ).toThrow(new ForbiddenException('Invalid auth origin'));
  });

  it('allows non-browser requests without origin metadata', () => {
    const service = createHarness({ WEB_ORIGIN: 'https://app.example.com' });

    expect(() => service.assertAllowedCookieRequestOrigin(createRequest({}))).not.toThrow();
  });
});
