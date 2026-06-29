import { IsEnum } from 'class-validator';

export enum TrendMetric {
  DurationS = 'duration_s',
  DynamicRangeSt = 'dynamic_range_st',
  F0MaxHz = 'f0_max_hz',
  F0MinHz = 'f0_min_hz',
  LongestSustainS = 'longest_sustain_s',
  PitchStabilityCents = 'pitch_stability_cents',
  VoicedFrameCount = 'voiced_frame_count',
  VoicedRatio = 'voiced_ratio',
}

export class TrendsQueryDto {
  @IsEnum(TrendMetric)
  metric!: TrendMetric;
}
