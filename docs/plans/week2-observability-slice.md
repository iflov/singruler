# Plan — Week2 Slice: 관측성 — Python 워커 메트릭 + Streams 큐 길이 + audio-pipeline 대시보드

> Status: **DRAFT (pending approval)** — 구현 에이전트에게 넘기는 정본. 실행 승인 전까지 소스 변경 없음.
> Scope: ROADMAP Week 2 의 "Prometheus+Grafana+Loki 배포, 큐 길이·잡 처리량·API 응답시간 대시보드" 항목 (ADR-009).
> 선행: week2-audio-metrics-slice.md (pYIN 지표 구현) — Python 워커가 `analyze()` 실행 완료 상태여야 처리시간 계측이 의미 있음.
> 관련: infra-terraform-gke-slice.md (GKE 클러스터·네트워크 — GKE 배포 매니페스트는 이 슬라이스 완료 후 적용).

---

## 목표 한 줄

Python 워커에 `prometheus_client` HTTP 서버(잡 처리량·실패·처리시간)를 추가하고, NestJS API에 `StreamsQueueMetricsService`(analysis:jobs XLEN/XPENDING 게이지)를 추가해 Prometheus가 두 소스를 스크랩하게 한다. Grafana `audio-pipeline.json` 대시보드 as-code(큐 길이, 잡 처리량/실패, API p50/p95)를 추가한다. **로컬 docker-compose에서 전부 검증하고, GKE 매니페스트 골격(infra/k8s/observability/)은 infra-terraform-gke-slice 의존으로 작성만 해둔다.**

---

## 현재 저장소 상태 — 검증된 사실

| 컴포넌트                           | 상태                  | 근거                                                                                                       |
| ---------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------- |
| API `/v1/system/metrics`           | ✅ **동작 중**        | `src/infra/metrics/` (MetricsService·MetricsController·MetricsInterceptor)                                 |
| API HTTP 메트릭                    | ✅ **노출 중**        | `app_http_request_duration_seconds{method,route,status_code}` Histogram + `app_http_active_requests` Gauge |
| API BullMQ 메트릭                  | ✅ **노출 중**        | `bullmq-metrics.service.ts` → `app_bullmq_*` (BullMQ background-jobs 큐 전용)                              |
| `RedisService` (redis-queue)       | ✅ **전역 주입 가능** | `RedisModule` @Global() + `REDIS_HOST`=redis(redis-queue 컨테이너)                                         |
| Loki docker-compose                | ✅ **동작 중**        | `loki:3100`, pino-loki `LOG_LOKI_ENABLED=true`                                                             |
| Prometheus docker-compose          | ✅ **동작 중**        | `prometheus:9090`, `ops/prometheus/prometheus.yml` → app:3000 스크랩                                       |
| Grafana docker-compose             | ✅ **동작 중**        | `grafana:3001`, provisioning/datasources + 5 JSON 대시보드                                                 |
| Grafana datasources as-code        | ✅ **존재**           | `ops/grafana/provisioning/datasources/datasources.yml` (Prometheus + Loki)                                 |
| Python 워커 메트릭                 | ❌ **없음**           | `__main__.py`·`config.py` — prometheus_client 미사용                                                       |
| analysis:jobs 큐 길이 메트릭       | ❌ **없음**           | XLEN/XPENDING 노출 없음                                                                                    |
| Prometheus 워커 스크랩             | ❌ **없음**           | prometheus.yml에 worker 잡 없음                                                                            |
| audio-pipeline 대시보드            | ❌ **없음**           | 5개 기존 대시보드에 큐/워커 패널 없음                                                                      |
| docker-compose worker-audio 서비스 | ❌ **없음**           | docker-compose.yml에 미등록                                                                                |
| infra/k8s/observability/           | ❌ **없음**           | infra/ 아래 fake-gcs만 존재                                                                                |

> **주의**: `ops/grafana/provisioning/dashboards/json/bullmq-jobs.json` 은 BullMQ `background-jobs` 큐 전용이고, Redis Streams `analysis:jobs`·`feedback:jobs`와 무관하다. 신규 `audio-pipeline.json`과 충돌 없음.

---

## RALPLAN-DR Summary

### Principles

1. **기존 인프라 최대 활용**: 로컬 Prometheus/Grafana/Loki + `/v1/system/metrics` + pino-loki 이미 동작 → 신규 컴포넌트 최소화, 기존 ops/ 파일 확장 방식 채택.
2. **as-code 강제**: 대시보드·스크랩·데이터소스 설정은 `ops/` 파일로만 관리. Grafana UI 클릭 저장 금지.
3. **단일 진실원**: 큐 길이는 Redis(XLEN/XPENDING)가 정본 — 어느 쪽에서 읽어도 동일값. 워커 잡 지표(처리시간·카운터)는 Python 워커가 유일한 관찰자.
4. **라벨 카디널리티 관리**: `user_id`·`session_id` 등 고카디널리티 값은 Prometheus 라벨 **절대 금지**. Loki 필드 필터로만 처리.
5. **GKE 이식성 분리**: 로컬 docker-compose와 GKE 매니페스트를 `ops/`·`infra/k8s/`로 분리해 dev/prod parity 구조는 지금 만들되, GKE 적용은 infra 슬라이스 이후.

### Decision Drivers (top 3)

1. **큐 길이 소스**: 워커(Python) vs API(NestJS) vs redis-exporter(별도 컴포넌트) — 단일 진실원·스크랩 경제성·스케일아웃 동작.
2. **워커 메트릭 HTTP 서버 생명주기**: Python 워커는 `while True` long-lived 루프 → 별도 daemon 스레드에서 HTTP 서버 기동. 포트 결정·Prometheus 스크랩 잡 추가.
3. **대시보드 경계**: 기존 5개 패널과 중복 없이 신규 `audio-pipeline.json` 단독 추가.

### Viable Options

**O-큐길이 A — NestJS `StreamsQueueMetricsService` (채택)**

`RedisService`(redis-queue)가 이미 전역 주입 가능하고, Prometheus가 이미 API를 스크랩 중. `collect()` 콜백에서 `XLEN analysis:jobs`·`XPENDING analysis:jobs audio-workers` 를 게이지로 업데이트 → 새 스크랩 잡 불필요, 새 HTTP 서버 불필요.

- pros: Prometheus 설정 변경 없음, API가 큐 생성자이므로 큐 소관 명확, 스케일아웃 시 중복 없음(단일 API 인스턴스).
- cons: API 서비스에 워커 큐 길이 지식이 들어감(이미 XADD로 커플됨 → 추가 비용 최소).

**O-큐길이 B — Python 워커 게이지 (비채택)**

워커가 루프마다 XLEN/XPENDING을 게이지로 prometheus_client에 업데이트.

- cons: 워커 스케일아웃 시 동일 큐 길이가 N개 타깃에서 노출 → Prometheus scrape에서 max/avg 집계 필요, 새 스크랩 잡 필요.
- 비채택: 큐 생성자(API)가 노출하는 게 소관 더 명확하고 스크랩 추가 불필요.

**O-큐길이 C — redis-exporter 신규 컴포넌트 (비채택)**

oliver006/redis_exporter로 Redis 전체 지표 노출. MVP에 과설계 + redis-session·BullMQ까지 혼재 + 컴포넌트·메모리 추가.

**O-워커잡지표 — Python `prometheus_client` HTTP 서버 (채택)**

`start_http_server(port, registry=REGISTRY)` → daemon 스레드. 포트 `8001`(`WORKER_METRICS_PORT` 환경변수로 덮어쓰기). Prometheus에 `worker-audio` 스크랩 잡 추가.

**선택: 큐길이=A(NestJS) + 워커잡지표=prometheus_client(Python)**

---

## 노출할 메트릭 정의 (이 슬라이스에서 확정 — 구현·대시보드 계약)

### NestJS API 추가 메트릭 (prefix = `app_`)

| 메트릭 이름                 | 타입  | 라벨              | 의미                                         |
| --------------------------- | ----- | ----------------- | -------------------------------------------- |
| `app_streams_queue_length`  | Gauge | `stream`          | `XLEN {stream}` — 스트림 총 엔트리 수        |
| `app_streams_queue_pending` | Gauge | `stream`, `group` | `XPENDING {stream} {group}` — ack 대기 잡 수 |

- `stream` 라벨값: `"analysis:jobs"` (이 슬라이스), 추후 `"feedback:jobs"` 확장 가능.
- `group` 라벨값: `"audio-workers"`.
- `collect()` 콜백에서 스크랩 시점에 Redis 호출 → **스크랩 간격(15s) 주기로 갱신**.
- XPENDING 호출: `XPENDING analysis:jobs audio-workers - + 1` count 합산 or `XPENDING analysis:jobs audio-workers` summary의 `pending_count` 필드.

### Python 워커 추가 메트릭 (prefix = `worker_audio_`)

| 메트릭 이름                         | 타입      | 라벨 | 의미                                       |
| ----------------------------------- | --------- | ---- | ------------------------------------------ |
| `worker_audio_up`                   | Gauge     | 없음 | 워커 기동 완료 (1=정상)                    |
| `worker_audio_jobs_processed_total` | Counter   | 없음 | 처리 성공 누적                             |
| `worker_audio_jobs_failed_total`    | Counter   | 없음 | 처리 실패 누적                             |
| `worker_audio_job_duration_seconds` | Histogram | 없음 | 잡 처리 시간 (XREADGROUP 수신 → XACK 완료) |

- Histogram buckets: `[1, 2, 5, 10, 30, 60, 120]` (오디오 분석 시간 분포 반영).
- `worker_audio_up` : `start_metrics_server()` 직후 `.set(1)`.
- 라벨 없음: 이 워커는 단일 스트림(`analysis:jobs`)만 소비. 추후 멀티스트림 시 `stream` 라벨 추가.

### 기존 API 메트릭 (이 슬라이스 변경 없음)

- `app_http_request_duration_seconds{method,route,status_code}` — 대시보드에서 p50/p95 계산.
- `app_http_active_requests`
- `app_app_up`
- `app_bullmq_*` (BullMQ background-jobs 전용, 변경 없음)

---

## 변경/추가 파일

### A. NestJS API — Streams 큐 길이 게이지

**1. 신규 `src/infra/queue/streams-queue-metrics.service.ts`**

```typescript
// 역할: analysis:jobs Redis Stream의 XLEN/XPENDING을 Prometheus 게이지로 노출
// RedisService (redis-queue)와 MetricsService를 주입받아 collect() 콜백에서 Redis 호출
```

- `@Injectable() StreamsQueueMetricsService`
- 생성자에서 `Gauge({ collect: async () => { ... } })` 패턴 (→ `bullmq-metrics.service.ts` collect 패턴 참고)
- `app_streams_queue_length{stream="analysis:jobs"}` 게이지 등록
- `app_streams_queue_pending{stream="analysis:jobs",group="audio-workers"}` 게이지 등록
- XPENDING summary 응답 파싱: `client.xpending('analysis:jobs', 'audio-workers')` → `pendingCount` 필드
- `ANALYSIS_STREAM` / `ANALYSIS_GROUP` 상수는 환경변수 또는 `config/observability.config.json` 확장으로 주입 (하드코딩 금지)

**2. 변경 `src/infra/queue/queue.module.ts`**

- `StreamsQueueMetricsService` providers에 추가 + exports에 추가(선택).
- `RedisService`는 @Global()이므로 별도 imports 불필요.

### B. Python 워커 — prometheus_client 메트릭

**3. 신규 `worker-audio/worker_audio/metrics.py`**

```python
# 역할: 워커 전용 Prometheus 메트릭 레지스트리 + HTTP 서버 기동
# CollectorRegistry를 분리해 기본 python runtime 메트릭(gc, threads 등)은 제외 (선택: 포함 시 REGISTRY=default)
from prometheus_client import CollectorRegistry, Counter, Gauge, Histogram, start_http_server

REGISTRY = CollectorRegistry(auto_describe=True)

worker_up     = Gauge('worker_audio_up', 'Worker startup complete', registry=REGISTRY)
jobs_ok       = Counter('worker_audio_jobs_processed_total', '...', registry=REGISTRY)
jobs_fail     = Counter('worker_audio_jobs_failed_total', '...', registry=REGISTRY)
job_duration  = Histogram('worker_audio_job_duration_seconds', '...',
                    buckets=[1, 2, 5, 10, 30, 60, 120], registry=REGISTRY)

def start_metrics_server(port: int) -> None:
    """daemon 스레드로 HTTP 서버 기동. 포트 충돌 시 OSError를 main에서 잡아 fatal 처리."""
    start_http_server(port, registry=REGISTRY)
    worker_up.set(1)
```

**4. 변경 `worker-audio/worker_audio/__main__.py`**

- import `metrics`
- `main()` 초입에 `metrics.start_metrics_server(config.metrics_port)` 호출 (while 루프 전)
- `process_message()` 에 처리시간 측정 추가:
  ```python
  start = time.monotonic()
  try:
      ...
      metrics.jobs_ok.inc()
  except Exception:
      metrics.jobs_fail.inc()
      ...
  finally:
      metrics.job_duration.observe(time.monotonic() - start)
  ```

**5. 변경 `worker-audio/worker_audio/config.py`**

- `WorkerConfig` dataclass에 `metrics_port: int` 추가
- `load_config()`에 `metrics_port=int(os.getenv("WORKER_METRICS_PORT", "8001"))` 추가

**6. 변경 `worker-audio/requirements.txt`**

- `prometheus-client>=0.20,<1.0` 추가

### C. Prometheus 스크랩 설정

**7. 변경 `ops/prometheus/prometheus.yml`**

```yaml
scrape_configs:
  - job_name: app
    metrics_path: /v1/system/metrics
    static_configs:
      - targets: [app:3000] # 기존 — 변경 없음

  - job_name: worker-audio # 신규
    static_configs:
      - targets: [worker-audio:8001]

  - job_name: prometheus # 기존 — 변경 없음
    static_configs:
      - targets: [localhost:9090]
```

### D. Grafana 대시보드 as-code

**8. 신규 `ops/grafana/provisioning/dashboards/json/audio-pipeline.json`**

대시보드 UID: `audio-pipeline`, 제목: `Audio Pipeline`. 패널 구성:

| #   | 패널 제목                    | 쿼리                                                                                 | 시각화           |
| --- | ---------------------------- | ------------------------------------------------------------------------------------ | ---------------- |
| 1   | Queue Length (analysis:jobs) | `app_streams_queue_length{stream="analysis:jobs"}`                                   | Stat/Time series |
| 2   | Pending (Unacked) Jobs       | `app_streams_queue_pending{stream="analysis:jobs",group="audio-workers"}`            | Stat/Time series |
| 3   | Job Throughput (rate/5m)     | `rate(worker_audio_jobs_processed_total[5m])`                                        | Time series      |
| 4   | Job Failure Rate (rate/5m)   | `rate(worker_audio_jobs_failed_total[5m])`                                           | Time series      |
| 5   | Job Duration p50/p95         | `histogram_quantile(0.5, rate(worker_audio_job_duration_seconds_bucket[5m]))` / 0.95 | Time series      |
| 6   | API Response Time p50/p95    | `histogram_quantile(0.5/0.95, rate(app_http_request_duration_seconds_bucket[5m]))`   | Time series      |

- Prometheus datasource UID: `prometheus` (기존 `ops/grafana/provisioning/datasources/datasources.yml` 정합).
- JSON은 Grafana 11.x 포맷으로 작성. 수동 import 금지 — provisioning으로만 로드.
- 기존 `http-performance.json`의 API 응답시간 패널과 패널 ID 충돌 없도록 UID 분리.

### E. docker-compose — worker-audio 서비스 추가

**9. 변경 `docker-compose.yml`**

```yaml
worker-audio:
  build:
    context: ./worker-audio
    dockerfile: Dockerfile # 신규 작성 필요 (아래 §F-10 참조)
  container_name: worker-audio
  restart: unless-stopped
  depends_on:
    postgres:
      condition: service_healthy
    redis:
      condition: service_started
    fake-gcs-server:
      condition: service_started
  environment:
    REDIS_URL: redis://redis:6379/0
    PG_DSN: postgresql://${DB_USERNAME:-app}:${DB_PASSWORD:-app}@postgres:5432/${DB_DATABASE:-app}
    GCS_BUCKET: ${GCS_BUCKET:-singruler-local}
    GCS_PROJECT_ID: ${GCS_PROJECT_ID:-singruler-local}
    STORAGE_ENDPOINT: ${STORAGE_ENDPOINT:-http://fake-gcs-server:4443}
    STORAGE_PUBLIC_ENDPOINT: ${STORAGE_PUBLIC_ENDPOINT:-http://localhost:4443}
    WORKER_METRICS_PORT: 8001
  ports:
    - '${WORKER_METRICS_HOST_PORT:-8001}:8001'
```

- Prometheus `depends_on`에 `worker-audio` 추가.

**10. 신규 `worker-audio/Dockerfile`**

```dockerfile
FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY worker_audio/ ./worker_audio/
CMD ["python", "-m", "worker_audio"]
```

- `worker_audio/__main__.py`에 이미 `if __name__ == "__main__": sys.exit(main())` 있음.
- librosa 의존(numpy/soundfile) → `python:3.12-slim` 기반으로 충분. 빌드 타임 길 수 있으므로 레이어 캐시 최대화(requirements.txt 먼저 COPY).

### F. GKE 매니페스트 골격 (infra-terraform-gke-slice 의존 — 배포는 후속)

**infra/k8s/observability/ 신규 디렉토리:**

```
infra/k8s/observability/
  namespace.yaml                           # namespace: observability
  prometheus/
    configmap.yaml                         # prometheus.yml (K8s용 targets: API ClusterIP, worker ClusterIP)
    deployment.yaml                        # Deployment + emptyDir(or PVC) volume
    service.yaml                           # ClusterIP :9090
  grafana/
    configmap-datasources.yaml             # datasources.yml
    configmap-dashboards.yaml              # dashboards.yml + JSON 파일들
    deployment.yaml
    service.yaml                           # ClusterIP :3000 (or LoadBalancer/Ingress)
  loki/
    pvc.yaml                               # storageClassName: standard (GCS 백엔드는 추후 설정)
    deployment.yaml
    service.yaml                           # ClusterIP :3100
```

- `prometheus/configmap.yaml`의 scrape target은 K8s service 이름 (`api.default.svc`, `worker-audio.default.svc:8001`)으로 교체.
- Loki PVC 보존기간: `ops/loki-config.yaml` retention 정책 기본 744h(31일). GCS 백엔드 전환은 Week4 ops 슬라이스.
- **이 슬라이스에서는 파일 작성만, `kubectl apply` 는 infra-terraform-gke-slice 완료 후**.

---

## 작업 순서

1. **A — NestJS API Streams 게이지**: `streams-queue-metrics.service.ts` 작성 → `queue.module.ts` 등록 → 로컬 Redis 기동 후 `/v1/system/metrics` 응답에 `app_streams_queue_length`·`app_streams_queue_pending` 확인.

2. **B — Python 워커 메트릭**: `metrics.py` 작성 → `__main__.py`·`config.py` 수정 → `requirements.txt` 추가 → 로컬 단독 실행(`WORKER_METRICS_PORT=8001 python -m worker_audio`) 후 `curl localhost:8001` 로 `worker_audio_up 1` 확인.

3. **C — Prometheus 스크랩**: `ops/prometheus/prometheus.yml`에 `worker-audio` 잡 추가.

4. **E — docker-compose + Dockerfile**: `worker-audio/Dockerfile` 작성 → `docker-compose.yml`에 서비스 추가 → `docker compose up -d` → Prometheus Targets 페이지에서 `app`·`worker-audio` 모두 UP 확인.

5. **D — Grafana 대시보드**: `audio-pipeline.json` 작성 → `docker compose restart grafana` → Grafana에서 Audio Pipeline 대시보드 패널 6개 로드 확인.

6. **F — GKE 골격**: `infra/k8s/observability/` 디렉토리·파일 작성 (배포 실행 불필요).

7. **검증**: §Acceptance Criteria 전부 체크 → 실제 출력 첨부 후 "통과" 선언.

---

## 리스크 / 완화

| 리스크                                                                                                    | 심각도 | 완화                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| **Python worker Dockerfile 빌드 실패** (librosa/numpy 의존성 — slim 이미지 누락 패키지)                   | HIGH   | librosa 공식 이슈 확인: `python:3.12-slim`에서 `libsndfile1` apt 패키지 필요할 수 있음. 빌드 실패 시 `python:3.12` 전환 또는 `RUN apt-get install -y libsndfile1` 추가. |
| **metrics_port 충돌 / daemon 스레드 복구 불가** — start_http_server가 OSError 발생 시 워커 전체 기동 실패 | HIGH   | `main()`에서 OSError 포착 → 로그 후 fatal 종료(K8s restart policy 활용). docker-compose `restart: unless-stopped`.                                                      |
| **큐 길이 게이지 스크랩 시 Redis 레이턴시 스파이크** — collect() 콜백이 스크랩마다 Redis 2회 호출         | MED    | Prometheus 스크랩 간격 15s → 부하 미미. Redis 호출 타임아웃 200ms 설정. 스크랩 지연 시 Prometheus target scrape duration 모니터링                                       |
| **워커 스케일아웃 시 prometheus_client REGISTRY 포트 충돌** — 단일 노드에서 복수 워커 기동 시             | MED    | `WORKER_METRICS_PORT` 환경변수로 인스턴스별 포트 다름. K8s PodSpec에서 port 자동 할당 or ServiceMonitor per-pod. 이 슬라이스 범위(단일 워커)에선 비문제.                |
| **Loki 라벨 카디널리티 폭발** — pino-loki 로그에 user_id·session_id를 라벨로 추가 시                      | MED    | `pino.config.ts` `labels` 블록에 고카디널리티 값 절대 금지. user_id는 로그 메시지 필드로만 유지, Loki logfmt 필터(`                                                     | = "user_id=xxx"`)로 검색. |
| **Grafana JSON 포맷 불일치** — Grafana 11.x schema 변경으로 JSON 로드 실패                                | LOW    | docker-compose Grafana 버전 `11.6` 고정. 대시보드 JSON 작성 후 실제 Grafana에서 패널 로드 확인을 Acceptance Criteria에 포함.                                            |
| **BullMQ bullmq-jobs.json 혼동** — 기존 bullmq-jobs 대시보드가 analysis:jobs인 것처럼 오해                | LOW    | audio-pipeline.json 대시보드 제목·설명에 "Redis Streams analysis:jobs" 명시. bullmq-jobs는 NestJS 내부 background-jobs 전용임을 대시보드 description에 추가.            |
| **GKE PVC 보존기간 미설정 → Loki 디스크 무한 증가**                                                       | LOW    | `infra/k8s/observability/loki/deployment.yaml`에 retention config 기본값 명시(31일). Week4 ops 슬라이스에서 GCS 백엔드로 전환.                                          |

---

## 검증 방법

### 로컬 docker-compose 기준 (전부 실제 실행 출력 첨부)

1. **Prometheus Targets 확인**
   - `http://localhost:9090/targets` → `app` (app:3000) + `worker-audio` (worker-audio:8001) 모두 State=UP, Last Scrape 오류 없음.

2. **큐 길이 메트릭 확인**
   - `curl -s http://localhost:3000/v1/system/metrics | grep app_streams_queue` →
     ```
     app_streams_queue_length{stream="analysis:jobs"} 0
     app_streams_queue_pending{stream="analysis:jobs",group="audio-workers"} 0
     ```
   - 잡 적재 후 (`XADD analysis:jobs`): `app_streams_queue_length` 값 증가 확인.

3. **워커 메트릭 확인**
   - `curl -s http://localhost:8001/metrics | grep worker_audio` →
     ```
     worker_audio_up 1
     worker_audio_jobs_processed_total 0
     worker_audio_jobs_failed_total 0
     ```
   - 오디오 파일 업로드 → 분석 완료 후: `worker_audio_jobs_processed_total 1`, `worker_audio_job_duration_seconds_count 1` 확인.

4. **Grafana 대시보드 패널 확인**
   - `http://localhost:3001` → Audio Pipeline 대시보드 → 6개 패널 전부 "No data" 없이 로드.
   - 잡 처리 후 패널 3(Throughput)·5(Duration)에 데이터 표시.

5. **Loki 로그 확인**
   - Grafana → Explore → Loki → `{app="singruler"}` → 워커 로그 (`"Analyzed session ..."`) 조회.
   - ⚠️ 현재 Python 워커는 `logging.basicConfig`(구조화 로그 아님) → Loki 수집은 pino(NestJS) 로그만. 워커 JSON 로그 구조화는 이 슬라이스 선택 항목(아래 §선택 항목).

---

## Acceptance Criteria (testable)

- [ ] Prometheus Targets: `app` + `worker-audio` 모두 State=UP (스크랩 오류 없음).
- [ ] 큐 길이: `docker exec redis redis-cli XADD analysis:jobs '*' sessionId test objectKey test` 실행 후 `app_streams_queue_length{stream="analysis:jobs"}` 값 ≥ 1.
- [ ] 큐 길이: 워커가 잡을 소비·XACK 완료 후 `app_streams_queue_length` 값 감소 확인.
- [ ] 워커 메트릭: 오디오 파일 1건 업로드 → 분석 완료 후 `worker_audio_jobs_processed_total 1`, `worker_audio_job_duration_seconds_count 1`.
- [ ] 워커 기동 확인: `worker_audio_up 1` (분석 없이도 기동 직후 확인 가능).
- [ ] Grafana: Audio Pipeline 대시보드 6개 패널 전부 로드 (패널 로드 오류 없음).
- [ ] Loki: Grafana Explore에서 `{app="singruler"}` 쿼리로 NestJS 로그 조회 성공.
- [ ] as-code 강제: Grafana 재시작 후(`docker compose restart grafana`) 대시보드 자동 복원 확인 (UI 클릭 저장 없이).
- [ ] 기존 5개 대시보드 (bullmq-jobs, http-logs, http-performance, infra-health, nodejs-overview) 회귀 없음.
- [ ] `infra/k8s/observability/` 파일 존재 (배포 실행 불필요 — 파일 작성 확인).

---

## 선택 항목 (시간 여유 시 — 필수 아님)

- **Python 워커 JSON 구조화 로그**: `logging.basicConfig` → `python-json-logger` + pino-loki 유사 배치 설정. Loki에서 `|json | session_id="xxx"` 필터 가능해짐.
- **XAUTOCLAIM 재시도 대시보드 패널**: `app_streams_queue_pending` 이 오래 높으면 재시도 실패 신호 → Week1 잔여(XAUTOCLAIM DLQ) 구현 시 패널 추가.

---

## ADR (이 슬라이스)

- **Decision**: Streams 큐 길이(XLEN/XPENDING)는 API NestJS `StreamsQueueMetricsService`에서 게이지로 노출(기존 스크랩 재사용). 워커 잡 지표(처리량·실패·처리시간)는 Python `prometheus_client` HTTP 서버(포트 8001)에서 노출. Grafana `audio-pipeline.json` 대시보드 as-code 추가. GKE 매니페스트는 infra 슬라이스 의존으로 골격만.
- **Drivers**: ADR-009(self-host 관측성), 기존 인프라 최대 활용, as-code 강제, 라벨 카디널리티 관리.
- **Alternatives considered**: 워커 큐길이 게이지(스케일아웃 중복), redis-exporter(과설계) — 모두 비채택.
- **Consequences**: `prometheus-client` 의존 추가(Python), `ops/prometheus/prometheus.yml` 워커 잡 추가, `infra/k8s/` 디렉토리 신설.
- **Follow-ups**: Python 워커 JSON 구조화 로그(Loki 필터), XAUTOCLAIM DLQ 재시도 패널(Week1 잔여), Loki GCS 백엔드(Week4), GKE 배포 적용(infra 슬라이스 이후), HPA 메트릭(큐 길이 → 워커 오토스케일, ADR-001 2차).
