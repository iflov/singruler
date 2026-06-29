import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';

import { parseOriginList } from '../common/utils/origin.util';
import { AuthService } from './auth.service';
import type { AuthRequestContext, AuthTokenResponse, JwtPrincipal } from './auth.types';
import { CurrentUser } from './decorators/current-user.decorator';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';

interface PublicAuthTokenResponse {
  accessToken: string;
  user: AuthTokenResponse['user'];
}

type RefreshCookieSameSite = 'lax' | 'none';

@Controller({ path: 'auth', version: '1' })
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
  ) {}

  @Post('register')
  async register(@Body() dto: RegisterDto, @Req() request: Request) {
    return this.authService.register(dto, this.getRequestContext(request));
  }

  @Post('login')
  @HttpCode(200)
  async login(
    @Body() dto: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<PublicAuthTokenResponse> {
    this.assertAllowedCookieRequestOrigin(request);
    const auth = await this.authService.login(dto, this.getRequestContext(request));
    this.setRefreshCookie(response, auth.refreshToken, auth.refreshExpiresAt);

    return this.toPublicAuthTokenResponse(auth);
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<PublicAuthTokenResponse> {
    this.assertAllowedCookieRequestOrigin(request);
    const auth = await this.authService.refresh(this.getRefreshCookie(request));
    this.setRefreshCookie(response, auth.refreshToken, auth.refreshExpiresAt);

    return this.toPublicAuthTokenResponse(auth);
  }

  @Post('logout')
  @HttpCode(200)
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ loggedOut: true }> {
    this.assertAllowedCookieRequestOrigin(request);
    const result = await this.authService.logout(this.getRefreshCookie(request));
    this.clearRefreshCookie(response);

    return result;
  }

  private toPublicAuthTokenResponse(auth: AuthTokenResponse): PublicAuthTokenResponse {
    return {
      accessToken: auth.accessToken,
      user: auth.user,
    };
  }

  private getRefreshCookie(request: Request): string {
    const cookieName = this.getRefreshCookieName();
    const cookies = request.cookies as unknown as Record<string, string | undefined> | undefined;
    const refreshToken = cookies?.[cookieName];

    if (refreshToken === undefined || refreshToken === '') {
      throw new UnauthorizedException('Missing refresh token');
    }

    return refreshToken;
  }

  private setRefreshCookie(response: Response, refreshToken: string, expiresAt: Date): void {
    response.cookie(this.getRefreshCookieName(), refreshToken, {
      expires: expiresAt,
      httpOnly: true,
      sameSite: this.getRefreshCookieSameSite(),
      secure: this.getRefreshCookieSecure(),
    });
  }

  private clearRefreshCookie(response: Response): void {
    response.clearCookie(this.getRefreshCookieName(), {
      httpOnly: true,
      sameSite: this.getRefreshCookieSameSite(),
      secure: this.getRefreshCookieSecure(),
    });
  }

  private getRefreshCookieName(): string {
    return this.configService.get<string>('REFRESH_COOKIE_NAME') ?? 'rt';
  }

  private getRefreshCookieSameSite(): RefreshCookieSameSite {
    return this.configService.get<RefreshCookieSameSite>('COOKIE_SAMESITE') ?? 'lax';
  }

  private getRefreshCookieSecure(): boolean {
    return this.configService.get<boolean>('COOKIE_SECURE') ?? false;
  }

  private assertAllowedCookieRequestOrigin(request: Request): void {
    const requestOrigin = request.get('origin') ?? this.getRefererOrigin(request.get('referer'));

    if (requestOrigin === null) {
      return;
    }

    if (!this.getAllowedWebOrigins().includes(requestOrigin)) {
      throw new ForbiddenException('Invalid auth origin');
    }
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

  private getAllowedWebOrigins(): string[] {
    const value = this.configService.get<string>('WEB_ORIGIN') ?? 'http://localhost:3002';

    return parseOriginList(value);
  }

  private getRequestContext(request: Request): AuthRequestContext {
    return {
      ip: request.ip ?? null,
      userAgent: request.get('user-agent') ?? null,
    };
  }
}

@Controller({ version: '1' })
export class MeController {
  constructor(private readonly authService: AuthService) {}

  @Get('me')
  @UseGuards(JwtAuthGuard)
  async me(@CurrentUser() user: JwtPrincipal) {
    return this.authService.me(user.userId);
  }
}
