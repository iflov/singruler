import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { SignOptions } from 'jsonwebtoken';

import { RedisModule } from '../infra/redis/redis.module';
import { AuthController, MeController } from './auth.controller';
import { AuthService } from './auth.service';
import { AuthEvent } from './entities/auth-event.entity';
import { TokenFamily } from './entities/token-family.entity';
import { User } from './entities/user.entity';
import { PasswordService } from './password.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import { TokenService } from './token.service';

@Module({
  controllers: [AuthController, MeController],
  imports: [
    TypeOrmModule.forFeature([User, TokenFamily, AuthEvent]),
    PassportModule,
    RedisModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const expiresIn = (configService.get<string>('JWT_ACCESS_TTL') ??
          '900s') as SignOptions['expiresIn'];

        return {
          secret: configService.getOrThrow<string>('JWT_ACCESS_SECRET'),
          signOptions: {
            algorithm: 'HS256',
            expiresIn,
          },
        };
      },
    }),
  ],
  providers: [AuthService, PasswordService, TokenService, JwtStrategy],
  exports: [AuthService],
})
export class AuthModule {}
