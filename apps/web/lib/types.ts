export const TREND_METRICS = [
  'pitch_stability_cents',
  'f0_min_hz',
  'f0_max_hz',
  'longest_sustain_s',
  'dynamic_range_st',
  'voiced_ratio',
  'duration_s',
  'voiced_frame_count',
] as const;

export type TrendMetric = (typeof TREND_METRICS)[number];

export const TREND_METRIC_LABELS: Record<TrendMetric, string> = {
  duration_s: 'Duration (s)',
  dynamic_range_st: 'Dynamic range (st)',
  f0_max_hz: 'F0 max (Hz)',
  f0_min_hz: 'F0 min (Hz)',
  longest_sustain_s: 'Longest sustain (s)',
  pitch_stability_cents: 'Pitch stability (cents)',
  voiced_frame_count: 'Voiced frames',
  voiced_ratio: 'Voiced ratio',
};

export interface SessionMetricResponse {
  analyzerVersion: string | null;
  createdAt: string;
  durationS: number | null;
  dynamicRangeSt: number | null;
  f0MaxHz: number | null;
  f0MinHz: number | null;
  id: string;
  longestSustainS: number | null;
  pitchStabilityCents: number | null;
  voicedFrameCount: number | null;
  voicedRatio: number | null;
}

export interface WeaknessFlagResponse {
  createdAt: string;
  evidence: Record<string, unknown>;
  id: string;
  severity: 'warning' | 'critical' | string;
  tag: string;
}

export interface SessionResponse {
  contentType: string | null;
  createdAt: string;
  id: string;
  metric: SessionMetricResponse | null;
  objectKey: string;
  originalFilename: string | null;
  status: string;
  updatedAt: string;
  weaknessFlags: WeaknessFlagResponse[];
}

export interface TrendPoint {
  analyzerVersion: string | null;
  recordedAt: string;
  sessionId: string;
  value: number;
}

export interface TrendResponse {
  metric: TrendMetric;
  points: TrendPoint[];
  versions: string[];
}
