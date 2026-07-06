import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';

import type { AuthRequestContext, AuthTokenResponse, AuthUserResponse } from './auth.types';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { User } from './entities/user.entity';
import { PasswordService } from './password.service';
import { AuthEventRepository } from './repository/auth-event.repository';
import { UserRepository } from './repository/user.repository';
import { TokenService } from './token.service';

@Injectable()
export class AuthService {
  constructor(
    private readonly users: UserRepository,
    private readonly authEvents: AuthEventRepository,
    private readonly passwordService: PasswordService,
    private readonly tokenService: TokenService,
  ) {}

  async register(
    dto: RegisterDto,
    context: AuthRequestContext = { ip: null, userAgent: null },
  ): Promise<{ user: AuthUserResponse }> {
    const email = this.normalizeEmail(dto.email);
    const existing = await this.users.findByEmail(email);

    if (existing !== null) {
      throw new ConflictException('Email already registered');
    }

    const passwordHash = await this.passwordService.hash(dto.password);
    const user = await this.users.save(this.users.createWithPasswordHash(email, passwordHash));
    const family = await this.tokenService.createFamily(user.id);

    await this.authEvents.recordBestEffort({
      familyId: family.id,
      ip: context.ip,
      type: 'register',
      userAgent: context.userAgent,
      userId: user.id,
    });

    return {
      user: this.toUserResponse(user),
    };
  }

  async login(
    dto: LoginDto,
    context: AuthRequestContext = { ip: null, userAgent: null },
  ): Promise<AuthTokenResponse> {
    const email = this.normalizeEmail(dto.email);
    const user = await this.users.findByEmail(email);

    if (user === null || user.passwordHash === null) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const passwordMatches = await this.passwordService.verify(user.passwordHash, dto.password);

    if (!passwordMatches) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const family = await this.tokenService.createFamily(user.id);
    const [accessToken, refreshToken] = await Promise.all([
      this.tokenService.issueAccess(user),
      this.tokenService.issueRefresh(user.id, family.id),
    ]);

    await this.authEvents.recordBestEffort({
      familyId: family.id,
      ip: context.ip,
      type: 'login',
      userAgent: context.userAgent,
      userId: user.id,
    });

    return {
      accessToken,
      refreshExpiresAt: refreshToken.expiresAt,
      refreshToken: refreshToken.rawToken,
      user: this.toUserResponse(user),
    };
  }

  async refresh(rawRefresh: string): Promise<AuthTokenResponse> {
    const rotated = await this.tokenService.rotate(rawRefresh);
    const user = await this.users.findById(rotated.userId);

    if (user === null) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const accessToken = await this.tokenService.issueAccess(user);

    return {
      accessToken,
      refreshExpiresAt: rotated.refreshToken.expiresAt,
      refreshToken: rotated.refreshToken.rawToken,
      user: this.toUserResponse(user),
    };
  }

  async logout(rawRefresh: string): Promise<{ loggedOut: true }> {
    await this.tokenService.revokeRawRefresh(rawRefresh, 'logout');

    return {
      loggedOut: true,
    };
  }

  async me(userId: string): Promise<{ user: AuthUserResponse }> {
    const user = await this.users.findById(userId);

    if (user === null) {
      throw new UnauthorizedException('Invalid access token');
    }

    return {
      user: this.toUserResponse(user),
    };
  }

  private normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  private toUserResponse(user: User): AuthUserResponse {
    return {
      createdAt: user.createdAt.toISOString(),
      email: user.email,
      id: user.id,
    };
  }
}
