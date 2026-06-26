# worker-audio

Week1 오디오 워커 스텁입니다. Redis Streams `analysis:jobs` consumer group으로 작업을 읽고,
GCS/fake-gcs에서 업로드 객체를 다운로드한 뒤 `duration_s`, `voiced_ratio`만 계산해
`session_metrics`에 저장합니다.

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
