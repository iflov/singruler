import { Module } from '@nestjs/common';

import { RedisModule } from '../redis/redis.module';
import { ThrottleRedisStorage } from './throttle-redis.storage';

@Module({
  imports: [RedisModule],
  providers: [ThrottleRedisStorage],
  exports: [ThrottleRedisStorage],
})
export class ThrottleModule {}
