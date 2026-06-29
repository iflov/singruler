# worker-audio

Redis Streams `analysis:jobs` consumer group으로 작업을 읽고, GCS/fake-gcs에서 업로드
객체를 다운로드한 뒤 `duration_s`, `voiced_ratio`, pYIN 기반 피치 지표를
`session_metrics`에 저장합니다.

피치 지표는 16kHz mono로 정규화한 뒤 `PitchExtractor` 포트 뒤의 pYIN 구현으로
산출합니다. 모든 분석 행은 `analyzer_version='pyin-1'`를 저장합니다.
`dynamic_range_st`는 Postgres generated column이므로 워커가 쓰지 않습니다.

배포 순서: 신규 워커는 `session_metrics` 신규 컬럼에 INSERT 하므로
`AddPitchMetrics` 마이그레이션을 먼저 적용한 뒤 워커를 배포해야 합니다.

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

- 성공 시에만 `XACK`합니다.
- 실패 시 `sessions.status='failed'`를 기록하고, 실패 메시지는 pending에 남겨 후속 재시도/DLQ 슬라이스에서 처리합니다.
