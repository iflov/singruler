import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

import { MetricsService } from '../metrics/metrics.service';
import { RedisService } from '../redis/redis.service';
import { StreamsQueueMetricsService } from './streams-queue-metrics.service';

const redisUrl = process.env.REDIS_TEST_URL;
const describeRedis = redisUrl ? describe : describe.skip;

describeRedis('Streams queue metrics with Redis', () => {
  const prefix = `srt4:${randomUUID()}`;
  const analysis = `${prefix}:analysis`;
  const feedback = `${prefix}:feedback`;
  const analysisDlq = `${prefix}:analysis-dlq`;
  const feedbackDlq = `${prefix}:feedback-dlq`;
  let client: Redis;
  let redisService: RedisService;
  let metrics: MetricsService;

  beforeAll(async () => {
    const url = new URL(redisUrl!);
    client = new Redis(redisUrl!);
    redisService = new RedisService(
      {
        host: url.hostname,
        port: Number(url.port || 6379),
        db: Number(url.pathname.slice(1) || 0),
        lazyConnect: true,
      },
      true,
    );
    const config = new ConfigService({
      ANALYSIS_STREAM: analysis,
      FEEDBACK_STREAM: feedback,
      ANALYSIS_DLQ_STREAM: analysisDlq,
      FEEDBACK_DLQ_STREAM: feedbackDlq,
      PROMETHEUS_METRIC_PREFIX: 'test_',
    });
    metrics = new MetricsService(config);
    new StreamsQueueMetricsService(metrics, redisService, config);
    await client.ping();
  });

  afterAll(async () => {
    await client.del(analysis, feedback, analysisDlq, feedbackDlq);
    await client.quit();
    redisService.getClient()?.disconnect();
  });

  it('reports actual DLQ lengths and returns to zero after entries are removed', async () => {
    await client.xadd(analysisDlq, '*', 'job', '1');
    await client.xadd(analysisDlq, '*', 'job', '2');
    await client.xadd(feedbackDlq, '*', 'job', '3');

    const populated = await metrics.render();
    expect(populated).toContain(`test_streams_dlq_length{stream="${analysisDlq}"} 2`);
    expect(populated).toContain(`test_streams_dlq_length{stream="${feedbackDlq}"} 1`);

    await client.del(analysisDlq, feedbackDlq);
    const empty = await metrics.render();
    expect(empty).toContain(`test_streams_dlq_length{stream="${analysisDlq}"} 0`);
    expect(empty).toContain(`test_streams_dlq_length{stream="${feedbackDlq}"} 0`);
  });

  it('omits former values during an unresponsive Redis scrape and recovers', async () => {
    const jobId = await client.xadd(analysis, '*', 'job', '4');
    await client.xgroup('CREATE', analysis, 'audio-workers', '0');
    await client.xreadgroup('GROUP', 'audio-workers', 'test-worker', 'STREAMS', analysis, '>');
    await client.xadd(analysisDlq, '*', 'job', '5');
    const healthy = await metrics.render();
    expect(healthy).toContain(`test_streams_queue_length{stream="${analysis}"} 1`);
    expect(healthy).toContain(
      `test_streams_queue_pending{group="audio-workers",stream="${analysis}"} 1`,
    );
    expect(healthy).toContain(`test_streams_dlq_length{stream="${analysisDlq}"} 1`);

    await client.call('CLIENT', 'PAUSE', '3500', 'ALL');
    const started = performance.now();
    const failed = await metrics.render();
    const elapsed = performance.now() - started;
    process.stdout.write(`Unresponsive Redis stream metrics scrape: ${elapsed.toFixed(0)} ms\n`);
    expect(elapsed).toBeLessThan(10_000);
    expect(failed).not.toContain('test_streams_queue_length{');
    expect(failed).not.toContain('test_streams_queue_pending{');
    expect(failed).not.toContain('test_streams_dlq_length{');
    for (const stream of [analysis, feedback, analysisDlq, feedbackDlq]) {
      expect(failed).toContain(`test_streams_queue_collect_success{stream="${stream}"} 0`);
    }

    await client.ping();
    const recovered = await metrics.render();
    expect(recovered).toContain(`test_streams_queue_length{stream="${analysis}"} 1`);
    expect(recovered).toContain(`test_streams_dlq_length{stream="${analysisDlq}"} 1`);
    for (const stream of [analysis, feedback, analysisDlq, feedbackDlq]) {
      expect(recovered).toContain(`test_streams_queue_collect_success{stream="${stream}"} 1`);
    }
    await client.xack(analysis, 'audio-workers', jobId!);
    await client.del(analysis, analysisDlq);
  }, 20_000);
});
