import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Gauge } from 'prom-client';

import { MetricsService } from '../metrics/metrics.service';
import { RedisService } from '../redis/redis.service';

type RedisPendingSummary = [number | string, string | null, string | null, unknown[]];

@Injectable()
export class StreamsQueueMetricsService {
  private readonly dlqGauge: Gauge<'stream'>;
  private readonly dlqStreams: string[];
  private readonly lengthGauge: Gauge<'stream'>;
  private readonly logger = new Logger(StreamsQueueMetricsService.name);
  private readonly pendingGauge: Gauge<'stream' | 'group'>;
  private readonly streams: Array<{ group: string; stream: string }>;

  constructor(
    metricsService: MetricsService,
    private readonly redisService: RedisService,
    configService: ConfigService,
  ) {
    this.streams = [
      {
        group: configService.get<string>('ANALYSIS_GROUP') ?? 'audio-workers',
        stream: configService.get<string>('ANALYSIS_STREAM') ?? 'analysis:jobs',
      },
      {
        group: configService.get<string>('FEEDBACK_GROUP') ?? 'rag-workers',
        stream: configService.get<string>('FEEDBACK_STREAM') ?? 'feedback:jobs',
      },
    ];

    this.dlqStreams = [
      configService.get<string>('ANALYSIS_DLQ_STREAM') ?? 'analysis:dlq',
      configService.get<string>('FEEDBACK_DLQ_STREAM') ?? 'feedback:dlq',
    ];

    const registry = metricsService.getRegistry();
    const prefix = metricsService.getPrefix();
    const lengthMetricName = `${prefix}streams_queue_length`;
    const pendingMetricName = `${prefix}streams_queue_pending`;
    const dlqMetricName = `${prefix}streams_dlq_length`;

    this.lengthGauge =
      (registry.getSingleMetric(lengthMetricName) as Gauge<'stream'> | undefined) ??
      new Gauge({
        collect: async () => {
          for (const { stream } of this.streams) {
            const length = await this.collectLength(stream);
            this.lengthGauge.set({ stream }, length);
          }
        },
        help: 'Current Redis Streams queue length',
        labelNames: ['stream'],
        name: lengthMetricName,
        registers: [registry],
      });

    this.dlqGauge =
      (registry.getSingleMetric(dlqMetricName) as Gauge<'stream'> | undefined) ??
      new Gauge({
        collect: async () => {
          for (const stream of this.dlqStreams) {
            this.dlqGauge.set({ stream }, await this.collectLength(stream));
          }
        },
        help: 'Current Redis Streams dead letter queue length',
        labelNames: ['stream'],
        name: dlqMetricName,
        registers: [registry],
      });

    this.pendingGauge =
      (registry.getSingleMetric(pendingMetricName) as Gauge<'stream' | 'group'> | undefined) ??
      new Gauge({
        collect: async () => {
          for (const { group, stream } of this.streams) {
            const pending = await this.collectPending(stream, group);
            this.pendingGauge.set({ group, stream }, pending);
          }
        },
        help: 'Current Redis Streams pending entries for a consumer group',
        labelNames: ['stream', 'group'],
        name: pendingMetricName,
        registers: [registry],
      });
  }

  private async collectLength(stream: string): Promise<number> {
    const client = this.redisService.getClient();

    if (client === null) {
      return 0;
    }

    try {
      return await client.xlen(stream);
    } catch (error) {
      this.logger.warn({ err: error, stream }, 'Failed to collect stream length');
      return 0;
    }
  }

  private async collectPending(stream: string, group: string): Promise<number> {
    const client = this.redisService.getClient();

    if (client === null) {
      return 0;
    }

    try {
      const summary = (await client.xpending(stream, group)) as unknown as RedisPendingSummary;

      return Number(summary[0] ?? 0);
    } catch (error) {
      if (error instanceof Error && error.message.includes('NOGROUP')) {
        return 0;
      }

      this.logger.warn({ err: error, group, stream }, 'Failed to collect stream pending count');
      return 0;
    }
  }
}
