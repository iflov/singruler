import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { Gauge } from 'prom-client';

import { MetricsService } from '../metrics/metrics.service';
import { RedisService } from '../redis/redis.service';

type RedisPendingSummary = [number | string, string | null, string | null, unknown[]];
const COLLECTION_TIMEOUT_MS = 2_000;

@Injectable()
export class StreamsQueueMetricsService {
  private readonly dlqGauge: Gauge<'stream'>;
  private readonly dlqStreams: string[];
  private readonly lengthGauge: Gauge<'stream'>;
  private readonly logger = new Logger(StreamsQueueMetricsService.name);
  private readonly pendingGauge: Gauge<'stream' | 'group'>;
  private readonly successGauge: Gauge<'stream'>;
  private readonly streams: Array<{ group: string; stream: string }>;
  private collection?: Promise<void>;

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
    const successMetricName = `${prefix}streams_queue_collect_success`;
    const collect = () => this.collect();

    this.lengthGauge =
      (registry.getSingleMetric(lengthMetricName) as Gauge<'stream'> | undefined) ??
      new Gauge({
        collect,
        help: 'Current Redis Streams queue length',
        labelNames: ['stream'],
        name: lengthMetricName,
        registers: [registry],
      });
    this.pendingGauge =
      (registry.getSingleMetric(pendingMetricName) as Gauge<'stream' | 'group'> | undefined) ??
      new Gauge({
        collect,
        help: 'Current Redis Streams pending entries for a consumer group',
        labelNames: ['stream', 'group'],
        name: pendingMetricName,
        registers: [registry],
      });
    this.dlqGauge =
      (registry.getSingleMetric(dlqMetricName) as Gauge<'stream'> | undefined) ??
      new Gauge({
        collect,
        help: 'Current Redis Streams dead letter queue length',
        labelNames: ['stream'],
        name: dlqMetricName,
        registers: [registry],
      });
    this.successGauge =
      (registry.getSingleMetric(successMetricName) as Gauge<'stream'> | undefined) ??
      new Gauge({
        collect,
        help: 'Redis Streams metric collection succeeded (1=success, 0=failure)',
        labelNames: ['stream'],
        name: successMetricName,
        registers: [registry],
      });
  }

  private collect(): Promise<void> {
    // prom-client collects the gauges concurrently. Share one collection so all four
    // describe the same scrape and concurrent scrapes cannot accumulate Redis requests.
    this.collection ??= this.collectStreams().finally(() => {
      this.collection = undefined;
    });
    return this.collection;
  }

  private async collectStreams(): Promise<void> {
    this.lengthGauge.reset();
    this.pendingGauge.reset();
    this.dlqGauge.reset();
    this.successGauge.reset();

    const sharedClient = this.redisService.getClient();
    if (sharedClient === null) {
      for (const { group, stream } of this.streams) {
        this.lengthGauge.set({ stream }, 0);
        this.pendingGauge.set({ group, stream }, 0);
      }
      for (const stream of this.dlqStreams) {
        this.dlqGauge.set({ stream }, 0);
      }
      return;
    }

    // A timed-out command can remain queued in ioredis. Use a scrape-owned connection
    // and close it on completion so queries never accumulate on the shared job client.
    const client = sharedClient.duplicate({
      commandTimeout: COLLECTION_TIMEOUT_MS,
      connectTimeout: COLLECTION_TIMEOUT_MS,
      lazyConnect: true,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    });
    client.on('error', (error: Error) => this.logger.debug(error.message));
    try {
      await Promise.all([
        ...this.streams.map(({ stream, group }) => this.collectJobStream(client, stream, group)),
        ...this.dlqStreams.map((stream) => this.collectDlqStream(client, stream)),
      ]);
    } finally {
      client.disconnect();
    }
  }

  private async collectJobStream(client: Redis, stream: string, group: string): Promise<void> {
    try {
      const [length, pending] = await Promise.all([
        client.xlen(stream),
        this.collectPending(client, stream, group),
      ]);
      this.lengthGauge.set({ stream }, length);
      this.pendingGauge.set({ group, stream }, pending);
      this.successGauge.set({ stream }, 1);
    } catch (error) {
      this.successGauge.set({ stream }, 0);
      this.logger.warn({ err: error, group, stream }, 'Failed to collect job stream metrics');
    }
  }

  private async collectDlqStream(client: Redis, stream: string): Promise<void> {
    try {
      const length = await client.xlen(stream);
      this.dlqGauge.set({ stream }, length);
      this.successGauge.set({ stream }, 1);
    } catch (error) {
      this.successGauge.set({ stream }, 0);
      this.logger.warn({ err: error, stream }, 'Failed to collect dead letter stream metrics');
    }
  }

  private async collectPending(client: Redis, stream: string, group: string): Promise<number> {
    try {
      const summary = (await client.xpending(stream, group)) as unknown as RedisPendingSummary;
      return Number(summary[0] ?? 0);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('NOGROUP')) {
        return 0;
      }
      throw error;
    }
  }
}
