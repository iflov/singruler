# Plan — Week1 Slice 2: 업로드(Signed URL) → 세션 → analysis:jobs → Python 워커 스텁

> Status: **DRAFT (pending approval)** — Codex 구현 대상. 구현 전 `/ralplan`로 합의 리뷰를 돌리거나 바로 승인 가능.
> Scope: ROADMAP Week 1 의 업로드 항목. IMPLEMENTATION*KICKOFF §3 의 수직 슬라이스 2~5단계.
> 선행: Slice 1(Postgres+pgvector + 인증 1차) 완료(commit `1ba3ad3`). 인증/redis-queue(`REDIS*\*`)/RedisService 2-provider 재사용.

## 목표 한 줄

로그인 사용자가 **업로드용 Signed URL**을 받아 GCS에 직접 PUT → `POST /sessions`로 완료 알림 → `sessions` 생성 + `XADD analysis:jobs` → **Python 워커 스텁**이 소비해 `duration_s·voiced_ratio`만 추출·저장 → `GET /sessions/:id`로 확인.

## RALPLAN-DR Summary

### Principles

1. 얇은 수직 슬라이스: 정확도보다 **흐름 관통**(업로드→큐→워커→조회)이 먼저.
2. ADR 준수: ADR-003(Redis Streams 고정, BullMQ 아님), ADR-006(GCS Signed URL·비공개·Lifecycle·키에 userId), ADR-005(잡은 redis-queue).
3. 추상화 뒤로: 스토리지는 `StorageProvider` 포트 뒤(GCS/로컬-fake 교체). 피치추출은 워커 내부 추상화(ADR-004 교체 트리거 대비).
4. 사용자별 격리: 모든 세션 접근에 소유자(userId) 검증.
5. 최소 변경: 기존 NestJS 앱 루트 구조 유지, 모노레포 이전은 보류(아래 Decision Drivers 참조).

### Decision Drivers (top 3)

1. **언어 경계**: Node가 XADD, Python이 XREADGROUP/XACK — Redis Streams가 계약(ADR-003).
2. **로컬 GCS 부재**: Signed URL 흐름을 로컬에서 돌리려면 fake-gcs-server + 스토리지 추상화 필요.
3. **첫 Python 워커 배치**: 모노레포 전면 이전(api→apps/api)은 이 슬라이스 범위 밖 → 루트에 `worker-audio/` 추가(최소).

### Viable Options

**O-구조 A — 루트에 `worker-audio/` 추가(권장)**: 기존 NestJS는 루트 유지, Python 워커만 루트 하위 디렉토리로.

- pros: 최소 변경, 슬라이스 빠름. cons: AGENTS.md §3 `/apps/*` 이상형과 임시 불일치.

**O-구조 B — 전면 모노레포(api→apps/api, +apps/worker-audio)**: AGENTS.md 구조 실현.

- cons: 대규모 이동(import/경로/CI/docker 전부) → 이 슬라이스에 과함. **비채택(후속 별도 슬라이스)**.

**O-스토리지 A — StorageProvider 포트 + GCS impl + 로컬 fake-gcs-server(권장)**: Signed URL 흐름을 로컬서 실제로 검증.

- pros: ADR-006 정합, e2e 가능. cons: compose 서비스 +1, signed URL 호환 주의.

**O-스토리지 B — 로컬은 파일시스템 PUT 흉내**: Signed URL 의미를 흉내만.

- cons: 실제 업로드 경로와 괴리 → 비채택.

**선택: 구조 A + 스토리지 A.**

---

## 변경/추가 파일 · 함수

### A. 스키마 (TypeORM 마이그레이션 — Node가 소스 오브 트루스)

1. **신규 `src/database/migrations/<ts>-InitSessions.ts`**
   - `up()`:
     - `sessions`: `id uuid pk default gen_random_uuid()`, `user_id uuid not null fk→users(id) on delete cascade`, `object_key text not null`, `original_filename varchar(255)`, `content_type varchar(128)`, `status varchar(16) not null default 'pending' check in ('pending','uploaded','processing','analyzed','failed')`, `created_at/updated_at timestamptz`.
     - `session_metrics`: `id uuid pk`, `session_id uuid not null fk→sessions(id) on delete cascade`, `duration_s double precision`, `voiced_ratio double precision`, `created_at timestamptz`. (Week2에서 pitch 지표 컬럼 추가 — 지금은 2개만.)
     - 인덱스: `idx_sessions_user_id`, `uniq_session_metrics_session_id`(1:1).
   - `down()`: 역순 drop. **컬럼 snake_case ↔ 엔티티 명시 매핑**(synchronize:false 드리프트 방지).

### B. NestJS API (`src/`)

2. **신규 `src/sessions/entities/session.entity.ts`** — `Session`(snake_case 매핑, `status` 리터럴 유니온 타입), `session-metric.entity.ts` — `SessionMetric`.
3. **신규 `src/storage/`** (스토리지 추상화)
   - `storage.port.ts` — `interface StoragePort { createUploadUrl(args), createDownloadUrl(key), buildObjectKey(userId, sessionId, ext) }`.
   - `gcs-storage.provider.ts` — `@google-cloud/storage` 기반 V4 Signed URL(PUT 업로드/GET 다운로드, contentType·만료 TTL). 로컬은 `STORAGE_ENDPOINT`(fake-gcs)로 클라이언트 구성.
   - `storage.module.ts` — `STORAGE` 토큰으로 provider 주입(env `STORAGE_PROVIDER`로 분기 여지).
4. **신규 `src/sessions/sessions.module.ts` / `sessions.service.ts` / `sessions.controller.ts`**
   - `sessions.controller.ts` (`/v1/sessions`, 전부 `JwtAuthGuard`):
     - `POST /upload-url` — body `{ filename, contentType }` → `sessions` 행 `pending` 생성(sessionId 확보) → `StoragePort.buildObjectKey(userId, sessionId, ext)` → `createUploadUrl` → `{ sessionId, objectKey, uploadUrl, expiresAt }` 반환.
     - `POST /` (confirm) — body `{ sessionId }` → **소유자 검증** → 객체 존재 확인(선택) → status `uploaded` → `SessionJobsProducer.enqueueAnalysis({sessionId,userId,objectKey})` → 세션 반환.
     - `GET /:id` — **소유자 검증** → 세션 + metrics(있으면) 반환. 다운로드 필요 시 `createDownloadUrl`로 단기 URL 동봉(선택).
   - `sessions.service.ts` — `createPending`, `confirmUploaded`, `getOwnedOrThrow`(소유자 아님 → 404/403), `attachMetrics`.
   - DTO: `create-upload-url.dto.ts`(filename, contentType class-validator), `confirm-session.dto.ts`(sessionId uuid).
5. **신규 `src/infra/queue/session-jobs.producer.ts`** — `enqueueAnalysis(job)` = `XADD analysis:jobs * ...` on **redis-queue(기본 RedisService 토큰)**.
   - **`src/infra/redis/redis.service.ts`**: `xAdd(stream, fields)` 메서드 추가(ioredis `client.xadd`). (queue 인스턴스에서만 사용; session 인스턴스 영향 없음.)
6. **`src/config/env.validation.ts`** (Joi 추가): `GCS_BUCKET`, `GCS_PROJECT_ID`, `STORAGE_PROVIDER`(default `gcs`), `STORAGE_ENDPOINT`(로컬 fake, optional), `SIGNED_URL_TTL_SEC`(default 900), `ANALYSIS_STREAM`(default `analysis:jobs`), `ANALYSIS_GROUP`(default `audio-workers`), `GOOGLE_APPLICATION_CREDENTIALS`(optional/로컬 fake면 불필요).
7. **`src/app.module.ts`** — `StorageModule`, `SessionsModule` 등록.
8. **`.env.example`** — 위 스토리지/스트림 키 섹션 추가(주석 포함).
9. **`package.json`** — `@google-cloud/storage` 추가.

### C. Python 워커 (신규 루트 `worker-audio/`)

10. `worker-audio/pyproject.toml`(또는 requirements.txt) — `redis`, `psycopg[binary]`, `soundfile`/`librosa`, `numpy`, `google-cloud-storage`(로컬은 fake endpoint).
11. `worker-audio/worker_audio/__main__.py` — 엔트리(`python -m worker_audio`): consumer group 보장(`XGROUP CREATE analysis:jobs audio-workers $ MKSTREAM`, BUSYGROUP 무시) → 루프 `XREADGROUP` → 처리 → `XACK`.
12. `worker_audio/processor.py` — `analyze(object_key) -> {duration_s, voiced_ratio}`: GCS(또는 fake)에서 오디오 다운로드 → `duration_s`(soundfile/librosa), `voiced_ratio`(간단 RMS 에너지 임계 기반; 피치추출 추상화 뒤, ADR-004 교체 트리거 대비).
13. `worker_audio/db.py` — psycopg로 `session_metrics` INSERT(snake_case 컬럼 계약 준수) + `sessions.status='analyzed'` 갱신. 실패 시 status `failed`.
14. `worker_audio/config.py` — env(REDIS_URL=queue, PG DSN, stream/group, storage endpoint/bucket).
15. `worker-audio/README.md` — 로컬 실행/검증 방법.

### D. docker-compose

16. **`docker-compose.yml`** — `fake-gcs-server`(`fsouza/fake-gcs-server`, scheme/public-host 설정으로 signed URL 호환) 서비스 추가, 초기 버킷 생성. (Python 워커는 로컬 `python -m worker_audio`로 실행; 컨테이너화는 후속.)

---

## 작업 순서

1. InitSessions 마이그레이션 + 엔티티(snake_case 계약).
2. StorageModule(포트 + GCS provider) + env + `@google-cloud/storage` 설치.
3. compose에 fake-gcs-server 추가 → 버킷 생성 → upload/download Signed URL 스모크(curl PUT/GET).
4. RedisService `xAdd` + SessionJobsProducer.
5. SessionsModule(service/controller/dto) — upload-url → confirm(XADD) → get. 소유자 검증.
6. `app.module` 배선 → `typecheck`.
7. Python 워커: config/db/processor/**main** + consumer group + XACK.
8. 합성 신호 테스트(사인파 wav → duration 알려진 값, voiced_ratio≈1.0; 무음→≈0).
9. e2e(Node): login → upload-url → fake-gcs PUT → POST /sessions → (워커 1회 실행) → GET /:id 지표 확인. 소유자 격리(타 사용자 401/404) 테스트.
10. `typecheck && lint && test && test:e2e` + 워커 통합 실행, 실제 출력 확인.

## 리스크 / 완화

- **fake-gcs Signed URL 호환**: V4 signed URL이 fake-gcs에서 검증되도록 `-scheme http -public-host localhost:<port>` 구성, contentType/method 일치. 안 되면 로컬은 resumable/직접 PUT 경로로 폴백(주석).
- **언어 간 스키마 커플링**: Python이 snake_case 컬럼·status 값에 의존 → 마이그레이션이 계약 소스. 워커에 컬럼 상수화 + 통합테스트로 가드.
- **Streams 소비 반복성/유실**: consumer group `MKSTREAM` 멱등 생성; 성공 시에만 XACK; 실패는 pending 잔류 → 후속에 `XAUTOCLAIM` 기반 재시도/DLQ(`analysis:jobs:dead`). 이번 스텁은 XACK-on-success + 실패 시 status `failed` + 로그(최소).
- **소유자 격리 누락**: 모든 엔드포인트 userId 일치 검증, e2e에 타 사용자 접근 거부 케이스.
- **redis-queue vs session 혼동**: XADD는 기본 RedisService(queue)만 사용, SESSION_REDIS는 인증 전용 유지.
- **모노레포 미실현**: 루트 `worker-audio/`는 임시 — 후속 `apps/` 이전 슬라이스에서 정리(Follow-ups).
- **GCS 자격증명/로컬**: 로컬은 fake endpoint라 ADC 불필요; 프로덕션은 Workload Identity(인프라 슬라이스).

## 검증 방법

- 스토리지: fake-gcs로 upload Signed URL PUT 200, download GET로 바이트 일치.
- 큐: `POST /sessions` 후 `XLEN analysis:jobs` 증가 → 워커 실행 후 `XPENDING` 0.
- 워커 합성 신호: 440Hz 사인파 3s wav → `duration_s≈3.0`, `voiced_ratio≈1.0`; 무음 3s → `voiced_ratio≈0`. (AGENTS.md §7 합성 신호 고정 입력 원칙.)
- e2e: 전 흐름 1회 성공 + 타 사용자 격리 거부. 응답 포맷 `{code,message,data}` 계약.
- 전부 실제 실행 출력 첨부 후 "통과" 선언.

## ADR (이 슬라이스)

- **Decision**: 업로드는 GCS Signed URL 직접 PUT(API 우회), 완료 알림으로 `sessions` 생성 + `XADD analysis:jobs`(redis-queue), Python 워커가 Streams consumer group으로 소비해 `session_metrics` 적재. 스토리지는 포트 뒤(GCS/로컬 fake).
- **Drivers**: ADR-003/006/005 정합, 로컬 검증 가능성, 첫 워커 최소 도입.
- **Alternatives**: 전면 모노레포 이전(과함), 로컬 파일시스템 흉내(실 경로 괴리) — 비채택.
- **Consequences**: compose에 fake-gcs +1, 루트 `worker-audio/` 임시 디렉토리, 언어 간 스키마 계약 관리 필요.
- **Follow-ups**: `XAUTOCLAIM` 재시도/DLQ, Week2 pYIN 실지표 + 합성 테스트 확장, `apps/` 모노레포 이전, 워커 컨테이너화·Spot 풀(ADR-001), GCS Lifecycle/Workload Identity(인프라 슬라이스), 다운로드 URL UI 연동.

```

```
