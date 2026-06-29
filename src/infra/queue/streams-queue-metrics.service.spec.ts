import { ConfigService } from '@nestjs/config';
import { Registry } from 'prom-client';

import { StreamsQueueMetricsService } from './streams-queue-metrics.service';

function createMocks(options: { pendingError?: Error; redisEnabled?: boolean } = {}) {
  const registry = new Registry();
  const metricsService = {
    getRegistry: () => registry,
    getPrefix: () => 'test_',
  };
  const redisClient = {
    xlen: jest.fn().mockResolvedValue(4),
    xpending: jest.fn().mockResolvedValue([2, '1-0', '2-0', []]),
  };

  if (options.pendingError !== undefined) {
    redisClient.xpending.mockRejectedValue(options.pendingError);
  }

  const redisService = {
    getClient: () => (options.redisEnabled === false ? null : redisClient),
  };
  const configService = new ConfigService({
    ANALYSIS_GROUP: 'audio-workers',
    ANALYSIS_STREAM: 'analysis:jobs',
  });

  new StreamsQueueMetricsService(metricsService as never, redisService as never, configService);

  return { redisClient, registry };
}

describe('StreamsQueueMetricsService', () => {
  it('registers stream length and pending gauges', () => {
    const { registry } = createMocks();

    expect(registry.getSingleMetric('test_streams_queue_length')).toBeDefined();
    expect(registry.getSingleMetric('test_streams_queue_pending')).toBeDefined();
  });

  it('collects XLEN and XPENDING values on scrape', async () => {
    const { redisClient, registry } = createMocks();

    const metrics = await registry.metrics();

    expect(redisClient.xlen).toHaveBeenCalledWith('analysis:jobs');
    expect(redisClient.xpending).toHaveBeenCalledWith('analysis:jobs', 'audio-workers');
    expect(metrics).toContain('test_streams_queue_length{stream="analysis:jobs"} 4');
    expect(metrics).toContain('test_streams_queue_pending{');
    expect(metrics).toContain('stream="analysis:jobs"');
    expect(metrics).toContain('group="audio-workers"');
    expect(metrics).toContain('} 2');
  });

  it('defaults pending count to 0 when the consumer group has not been created', async () => {
    const { registry } = createMocks({ pendingError: new Error('NOGROUP No such key') });

    const metrics = await registry.metrics();

    expect(metrics).toContain('test_streams_queue_pending{');
    expect(metrics).toContain('stream="analysis:jobs"');
    expect(metrics).toContain('group="audio-workers"');
    expect(metrics).toContain('} 0');
  });

  it('defaults gauges to 0 when Redis queue metrics are disabled', async () => {
    const { registry } = createMocks({ redisEnabled: false });

    const metrics = await registry.metrics();

    expect(metrics).toContain('test_streams_queue_length{stream="analysis:jobs"} 0');
    expect(metrics).toContain('test_streams_queue_pending{');
    expect(metrics).toContain('stream="analysis:jobs"');
    expect(metrics).toContain('group="audio-workers"');
    expect(metrics).toContain('} 0');
  });
});
