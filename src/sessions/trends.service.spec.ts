import { TrendMetric } from './dto/trends-query.dto';
import type { SessionMetricRepository } from './repository/session-metric.repository';
import { TrendsService } from './trends.service';

describe('TrendsService', () => {
  it('returns owner-scoped chronological points with numeric values and unique versions', async () => {
    const sessionMetrics = {
      findTrendRowsByUserAndMetric: jest.fn().mockResolvedValue([
        {
          analyzerVersion: 'pyin-v1',
          recordedAt: new Date('2026-07-01T00:00:00.000Z'),
          sessionId: 'session-1',
          songTitle: '봄날',
          value: '12.25',
        },
        {
          analyzerVersion: null,
          recordedAt: new Date('2026-07-02T00:00:00.000Z'),
          sessionId: 'session-2',
          songTitle: null,
          value: 15,
        },
        {
          analyzerVersion: 'pyin-v1',
          recordedAt: new Date('2026-07-03T00:00:00.000Z'),
          sessionId: 'session-3',
          songTitle: '봄날',
          value: '18.5',
        },
        {
          analyzerVersion: 'pyin-v2',
          recordedAt: new Date('2026-07-04T00:00:00.000Z'),
          sessionId: 'session-4',
          songTitle: '여름밤',
          value: '20',
        },
      ]),
    };
    const service = new TrendsService(sessionMetrics as unknown as SessionMetricRepository);

    const result = await service.getTrend('user-1', TrendMetric.DurationS);

    expect(sessionMetrics.findTrendRowsByUserAndMetric).toHaveBeenCalledWith(
      'user-1',
      TrendMetric.DurationS,
    );
    expect(result).toEqual({
      metric: TrendMetric.DurationS,
      points: [
        {
          analyzerVersion: 'pyin-v1',
          recordedAt: '2026-07-01T00:00:00.000Z',
          sessionId: 'session-1',
          songTitle: '봄날',
          value: 12.25,
        },
        {
          analyzerVersion: null,
          recordedAt: '2026-07-02T00:00:00.000Z',
          sessionId: 'session-2',
          songTitle: null,
          value: 15,
        },
        {
          analyzerVersion: 'pyin-v1',
          recordedAt: '2026-07-03T00:00:00.000Z',
          sessionId: 'session-3',
          songTitle: '봄날',
          value: 18.5,
        },
        {
          analyzerVersion: 'pyin-v2',
          recordedAt: '2026-07-04T00:00:00.000Z',
          sessionId: 'session-4',
          songTitle: '여름밤',
          value: 20,
        },
      ],
      versions: ['pyin-v1', 'pyin-v2'],
    });
  });

  it('returns an empty stable envelope when the owner has no metric points', async () => {
    const sessionMetrics = {
      findTrendRowsByUserAndMetric: jest.fn().mockResolvedValue([]),
    };
    const service = new TrendsService(sessionMetrics as unknown as SessionMetricRepository);

    await expect(service.getTrend('user-1', TrendMetric.PitchStabilityCents)).resolves.toEqual({
      metric: TrendMetric.PitchStabilityCents,
      points: [],
      versions: [],
    });
  });
});
