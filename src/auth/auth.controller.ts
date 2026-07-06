import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';

import { AuthService } from './auth.service';
import type { AuthRequestContext, AuthTokenResponse, JwtPrincipal } from './auth.types';
import { AuthCookieService } from './auth-cookie.service';
import { CurrentUser } from './decorators/current-user.decorator';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';

interface PublicAuthTokenResponse {
  accessToken: string;
  user: AuthTokenResponse['user'];
}

@Controller({ path: 'auth', version: '1' })
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly authCookieService: AuthCookieService,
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
    this.authCookieService.assertAllowedCookieRequestOrigin(request);
    const auth = await this.authService.login(dto, this.getRequestContext(request));
    this.authCookieService.setRefreshCookie(response, auth.refreshToken, auth.refreshExpiresAt);

    return this.toPublicAuthTokenResponse(auth);
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<PublicAuthTokenResponse> {
    this.authCookieService.assertAllowedCookieRequestOrigin(request);
    const auth = await this.authService.refresh(this.authCookieService.getRefreshCookie(request));
    this.authCookieService.setRefreshCookie(response, auth.refreshToken, auth.refreshExpiresAt);

    return this.toPublicAuthTokenResponse(auth);
  }

  @Post('logout')
  @HttpCode(200)
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ loggedOut: true }> {
    this.authCookieService.assertAllowedCookieRequestOrigin(request);
    const result = await this.authService.logout(this.authCookieService.getRefreshCookie(request));
    this.authCookieService.clearRefreshCookie(response);

    return result;
  }

  private toPublicAuthTokenResponse(auth: AuthTokenResponse): PublicAuthTokenResponse {
    return {
      accessToken: auth.accessToken,
      user: auth.user,
    };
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
