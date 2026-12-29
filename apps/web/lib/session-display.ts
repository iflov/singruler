import { isExpiredUpload } from './sessions';
import { type SessionResponse, TREND_METRIC_LABELS, type TrendMetric } from './types';

const STATUS_LABELS = new Map([
  ['pending', '업로드 대기'],
  ['uploaded', '분석 대기'],
  ['processing', '분석 중'],
  ['analyzed', '분석 완료'],
  ['failed', '분석 실패'],
]);

const WEAKNESS_LABELS = new Map([
  ['unstable_pitch', '음이 많이 흔들려요'],
  ['narrow_range', '음역이 좁아요'],
  ['short_sustain', '음을 짧게 유지했어요'],
]);

const SEVERITY_LABELS = new Map([
  ['warning', '주의'],
  ['critical', '집중 점검'],
]);

const COMPARATORS = new Map([
  ['<', '미만'],
  ['<=', '이하'],
  ['>', '초과'],
  ['>=', '이상'],
]);

export function sessionStatusLabel(session: SessionResponse, now: number): string {
  if (isExpiredUpload(session, now)) {
    return '업로드 미완료';
  }
  return STATUS_LABELS.get(session.status) ?? '상태를 확인할 수 없음';
}

export function sessionFailureMessage(reason: string | null): string {
  switch (reason) {
    case 'audio_too_long':
      return '녹음이 너무 깁니다. 파일을 짧게 잘라 다시 올려 주세요.';
    case 'audio_unreadable':
      return '녹음 파일을 읽을 수 없습니다. 소리가 재생되는 파일을 다시 올려 주세요.';
    default:
      return '분석에 실패했습니다. 잠시 후 녹음 파일을 다시 올려 주세요.';
  }
}

export function weaknessLabel(tag: string): string {
  return WEAKNESS_LABELS.get(tag) ?? '다른 분석 항목';
}

export function severityLabel(severity: string): string {
  return SEVERITY_LABELS.get(severity) ?? '심각도 정보 없음';
}

export function formatEvidence(evidence: Record<string, unknown>): string {
  const { comparator, metric, observed, threshold } = evidence;
  if (
    typeof metric !== 'string' ||
    !Object.hasOwn(TREND_METRIC_LABELS, metric) ||
    typeof observed !== 'number' ||
    !Number.isFinite(observed) ||
    typeof threshold !== 'number' ||
    !Number.isFinite(threshold)
  ) {
    return '근거 값을 표시할 수 없습니다.';
  }
  const comparison = typeof comparator === 'string' ? COMPARATORS.get(comparator) : undefined;
  const metricLabel = TREND_METRIC_LABELS[metric as TrendMetric];
  const unit = metricLabel.match(/\(([^)]+)\)$/)?.[1] ?? '';
  return `${metricLabel} · 측정값 ${observed}${unit} · 기준 ${threshold}${unit}${comparison === undefined ? '' : ` ${comparison}`}`;
}
