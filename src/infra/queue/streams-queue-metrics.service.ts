import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Gauge } from 'prom-client';

import { MetricsService } from '../metrics/metrics.service';
import { RedisService } from '../redis/redis.service';

type RedisPendingSummary = [number | string, string | null, string | null, unknown[]];

@Injectable()
export class StreamsQueueMetricsService {
  private readonly group: string;
  private readonly lengthGauge: Gauge<'stream'>;
  private readonly logger = new Logger(StreamsQueueMetricsService.name);
  private readonly pendingGauge: Gauge<'stream' | 'group'>;
  private readonly stream: string;

  constructor(
    metricsService: MetricsService,
    private readonly redisService: RedisService,
    configService: ConfigService,
  ) {
    this.stream = configService.get<string>('ANALYSIS_STREAM') ?? 'analysis:jobs';
    this.group = configService.get<string>('ANALYSIS_GROUP') ?? 'audio-workers';

    const registry = metricsService.getRegistry();
    const prefix = metricsService.getPrefix();
    const lengthMetricName = `${prefix}streams_queue_length`;
    const pendingMetricName = `${prefix}streams_queue_pending`;

    this.lengthGauge =
      (registry.getSingleMetric(lengthMetricName) as Gauge<'stream'> | undefined) ??
      new Gauge({
        collect: async () => {
          const length = await this.collectLength();
          this.lengthGauge.set({ stream: this.stream }, length);
        },
        help: 'Current Redis Streams queue length',
        labelNames: ['stream'],
        name: lengthMetricName,
        registers: [registry],
      });

    this.pendingGauge =
      (registry.getSingleMetric(pendingMetricName) as Gauge<'stream' | 'group'> | undefined) ??
      new Gauge({
        collect: async () => {
          const pending = await this.collectPending();
          this.pendingGauge.set({ group: this.group, stream: this.stream }, pending);
        },
        help: 'Current Redis Streams pending entries for a consumer group',
        labelNames: ['stream', 'group'],
        name: pendingMetricName,
        registers: [registry],
      });
  }

  private async collectLength(): Promise<number> {
    const client = this.redisService.getClient();

    if (client === null) {
      return 0;
    }

    try {
      return await client.xlen(this.stream);
    } catch (error) {
      this.logger.warn({ err: error, stream: this.stream }, 'Failed to collect stream length');
      return 0;
    }
  }

  private async collectPending(): Promise<number> {
    const client = this.redisService.getClient();

    if (client === null) {
      return 0;
    }

    try {
      const summary = (await client.xpending(
        this.stream,
        this.group,
      )) as unknown as RedisPendingSummary;

      return Number(summary[0] ?? 0);
    } catch (error) {
      if (error instanceof Error && error.message.includes('NOGROUP')) {
        return 0;
      }

      this.logger.warn(
        { err: error, group: this.group, stream: this.stream },
        'Failed to collect stream pending count',
      );
      return 0;
    }
  }
}
