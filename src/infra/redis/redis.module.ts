import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  buildRedisOptions,
  buildSessionRedisOptions,
  isFeatureEnabled,
} from '../../config/redis.config';
import { SESSION_REDIS } from './redis.constants';
import { RedisService } from './redis.service';

@Global()
@Module({
  providers: [
    {
      inject: [ConfigService],
      provide: RedisService,
      useFactory: (configService: ConfigService) =>
        new RedisService(
          buildRedisOptions(configService),
          isFeatureEnabled(configService.get<string | boolean>('REDIS_ENABLED')),
        ),
    },
    {
      inject: [ConfigService],
      provide: SESSION_REDIS,
      useFactory: (configService: ConfigService) =>
        new RedisService(
          buildSessionRedisOptions(configService),
          isFeatureEnabled(configService.get<string | boolean>('SESSION_REDIS_ENABLED')),
        ),
    },
  ],
  exports: [RedisService, SESSION_REDIS],
})
export class RedisModule {}
