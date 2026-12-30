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
  duration_s: '분석한 길이(초)',
  dynamic_range_st: '음역 넓이(반음)',
  f0_max_hz: '가장 높은 음(Hz)',
  f0_min_hz: '가장 낮은 음(Hz)',
  longest_sustain_s: '가장 길게 유지한 음(초)',
  pitch_stability_cents: '음 흔들림(센트)',
  voiced_frame_count: '음높이를 찾은 구간 수',
  voiced_ratio: '목소리가 있는 비율',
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
  severity: string;
  tag: string;
}

export interface SessionResponse {
  contentType: string | null;
  createdAt: string;
  failureReason: string | null;
  id: string;
  memo: string | null;
  metric: SessionMetricResponse | null;
  objectKey: string;
  originalFilename: string | null;
  songTitle: string | null;
  status: string;
  updatedAt: string;
  weaknessFlags: WeaknessFlagResponse[];
}

export interface SessionPageResponse {
  items: SessionResponse[];
  nextCursor: string | null;
}

export interface UploadUrlResponse {
  expiresAt: string;
  /** Byte ceiling baked into the signed x-goog-content-length-range header. */
  maxBytes: number;
  objectKey: string;
  sessionId: string;
  uploadUrl: string;
}

export interface CitationResponse {
  chunkId: string;
  docTitle: string;
  sourcePath: string;
  snippet: string;
}

export interface FeedbackResponse {
  body: string;
  citations: CitationResponse[];
  createdAt: string;
  flagsHash: string;
  id: string;
  model: string;
  sessionId: string;
  status: string;
}

export interface FeedbackQueuedResponse {
  entryId: string;
  requestId: string;
  status: 'queued';
}

export interface FeedbackRequestResponse {
  createdAt: string;
  failureReason: string | null;
  id: string;
  status: 'queued' | 'retrying' | 'succeeded' | 'failed';
  updatedAt: string;
}

export interface TrendPoint {
  analyzerVersion: string | null;
  recordedAt: string;
  sessionId: string;
  songTitle: string | null;
  value: number;
}

export interface TrendResponse {
  metric: TrendMetric;
  points: TrendPoint[];
  versions: string[];
}
