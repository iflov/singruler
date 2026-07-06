import { Body, Controller, Get, HttpCode, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';

import type { AuthRequestContext } from './auth.types';
import { AuthCookieService } from './auth-cookie.service';
import { OAuthCallbackDto } from './dto/oauth-callback.dto';
import { OAuthStartDto } from './dto/oauth-start.dto';
import { OAuthService } from './oauth.service';

@Controller({ path: 'auth/oauth', version: '1' })
export class OAuthController {
  constructor(
    private readonly oauthService: OAuthService,
    private readonly authCookieService: AuthCookieService,
  ) {}

  @Post('google')
  @HttpCode(200)
  async start(@Body() dto: OAuthStartDto): Promise<{ authorizeUrl: string }> {
    return this.oauthService.start({ returnTo: dto.returnTo });
  }

  @Get('google/callback')
  async callback(
    @Query() query: OAuthCallbackDto,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    if (query.error !== undefined) {
      response.redirect(302, this.oauthService.buildErrorReturnTo());
      return;
    }

    const auth = await this.oauthService.callback({
      code: query.code,
      context: this.getRequestContext(request),
      state: query.state,
    });

    this.authCookieService.setRefreshCookie(response, auth.refreshToken, auth.refreshExpiresAt);
    response.redirect(302, auth.returnTo);
  }

  private getRequestContext(request: Request): AuthRequestContext {
    return {
      ip: request.ip ?? null,
      userAgent: request.get('user-agent') ?? null,
    };
  }
}
