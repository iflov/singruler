import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { RedisModule } from '../redis/redis.module';
import { MetricsController } from './metrics.controller';
import { MetricsModule } from './metrics.module';

describe('MetricsModule without BullMQ', () => {
  it('registers stream metrics even when the BullMQ module is absent', async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          ignoreEnvFile: true,
          isGlobal: true,
          load: [() => ({ REDIS_ENABLED: false, SESSION_REDIS_ENABLED: false })],
        }),
        RedisModule,
        MetricsModule,
      ],
    }).compile();
    try {
      const metrics = await module.get(MetricsController).index();
      expect(metrics).toContain('app_streams_queue_length{stream="analysis:jobs"} 0');
      expect(metrics).toContain('app_streams_queue_pending{');
      expect(metrics).toContain('app_streams_dlq_length{stream="analysis:dlq"} 0');
      expect(metrics).toContain('# TYPE app_streams_queue_collect_success gauge');
      expect(metrics).not.toContain('app_streams_queue_collect_success{');
    } finally {
      await module.close();
    }
  });
});
