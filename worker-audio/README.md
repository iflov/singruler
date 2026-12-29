# worker-audio

Redis Streams `analysis:jobs` consumer group으로 작업을 읽고, GCS/fake-gcs에서 업로드
객체를 다운로드한 뒤 `duration_s`, `voiced_ratio`, pYIN 기반 피치 지표를
`session_metrics`에 저장합니다.

피치 지표는 16kHz mono로 정규화한 뒤 `PitchExtractor` 포트 뒤의 pYIN 구현으로
산출합니다. 모든 분석 행은 `analyzer_version='pyin-2'`를 저장합니다.
`dynamic_range_st`는 Postgres generated column이므로 워커가 쓰지 않습니다.

배포 순서: 신규 워커는 `session_metrics` 신규 컬럼에 INSERT 하므로
`AddPitchMetrics` 마이그레이션을 먼저 적용한 뒤 워커를 배포해야 합니다.

## 흔들림과 지속 시간

`worker_audio/notes.py`가 음높이 곡선을 음 단위로 나눈 뒤 두 지표를 계산합니다.

- `pitch_stability_cents`: 0.5초 이상인 음마다 직선 추세를 뺀 표준편차를 구하고,
  길이로 가중한 중앙값을 저장합니다. 그런 음이 없으면 null입니다.
- `longest_sustain_s`: 한 음 안에서 음높이 폭이 220센트를 넘지 않은 가장 긴 시간입니다.

`pyin-1`은 이웃한 16ms 프레임의 차이로 두 값을 계산했습니다. 정의가 다르므로 `pyin-1`과
`pyin-2`의 값은 서로 비교할 수 없습니다. 이미 저장된 행은 다시 계산하지 않습니다.
바꾼 이유와 한계는 [ADR-004](../docs/adr/ADR-004-audio-pitch-extraction.md#음-단위-지표-2026-12-29-pyin-2)에 있습니다.

## 설치

```bash
python3 -m venv .venv-worker-audio
. .venv-worker-audio/bin/activate
pip install -r worker-audio/requirements.txt
```

## 로컬 실행

```bash
docker compose up -d postgres redis fake-gcs-server
export REDIS_URL=redis://localhost:6379/0
export PG_DSN=postgresql://app:app@localhost:5432/app
export GCS_BUCKET=singruler-local
export STORAGE_ENDPOINT=http://localhost:4443
export ANALYSIS_STREAM=analysis:jobs
export ANALYSIS_GROUP=audio-workers
PYTHONPATH=worker-audio WORKER_ONCE=true python -m worker_audio
```

- 분석 결과를 저장하면 메시지를 `XACK`하고 삭제합니다.
- 읽을 수 없거나 길이 제한을 넘은 오디오는 첫 시도에서 `sessions.status='failed'`와
  `failure_reason`(`audio_unreadable`, `audio_too_long`)을 기록하고, 메시지를 `XACK`한 뒤
  삭제합니다. DLQ는 쓰지 않습니다.
- 저장소, DB, 디코더 실행 오류는 메시지를 pending에 남겨 다시 시도합니다.
  `ANALYSIS_MAX_RETRIES`(기본 3회)를 넘으면 DLQ로 옮기고 세션을 `failed`,
  `processing_failed`로 기록합니다. 이유는 [ADR-003](../docs/adr/ADR-003-job-queue.md)에 있습니다.

## 오디오 디코딩

WAV·FLAC 등 libsndfile에서 열 수 있는 입력은 기존 분석 경로를 사용합니다.
M4A(AAC), ADTS AAC, WebM(Opus)은 libsndfile에서 열리지 않을 때 FFmpeg로
디코딩합니다. FFmpeg 9.1 최소 빌드는 워커 이미지에 포함되어 있습니다.
로컬에서 이 경로를 테스트하려면 `fd` 프로토콜을 지원하는 FFmpeg 9.1을 PATH에 둡니다.

FFmpeg는 입력 바이트를 임시 파일의 열린 파일 디스크립터로만 받고, 48 kHz mono
float32 PCM을 표준 출력으로 반환합니다. 워커는 `MAX_AUDIO_DURATION_S`(기본 600초)를
실제 출력 샘플 수에 적용하며 디코딩 제한 시간은 30초입니다. 지원되지 않는 코덱,
손상된 입력, 오디오 없는 파일, 빈 업로드 또는 제한 위반은 분석 실패로 처리됩니다.

ADTS AAC에는 인코더의 앞 패딩(priming)과 마지막 블록의 끝 채움을 기록할 필드가 없어
원본 WAV보다 디코딩 길이가 길어질 수 있습니다. Apple의 AAC-LC 인코더 기준 최대
`(2112 + 1023) / 샘플률`초이며 44.1 kHz에서는 약 0.071초, 48 kHz에서는 약 0.065초입니다.
샘플률이 낮을수록 이 시간 차이가 커지고, 다른 인코더의 앞 패딩은 다를 수 있습니다.
실제 디코딩 길이로 상한을 판정하므로 상한에 가까운 ADTS 녹음은 거절될 수 있습니다.

합성 fixture의 생성 명령은 `tests/fixtures/README.md`에 있습니다.

```bash
PYTHONPATH=worker-audio python -m pytest worker-audio/tests -q
```

FFmpeg가 로컬에 없으면 새 디코더 테스트는 건너뜁니다. 워커 이미지에서 같은 테스트를
실행해 포함된 최소 빌드로 확인합니다. 라이선스와 갱신 절차는
[ADR-004](../docs/adr/ADR-004-audio-pitch-extraction.md)를 참고합니다.
