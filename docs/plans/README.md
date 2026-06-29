# docs/plans — 슬라이스 계획 인덱스 + 교차 계약

> 이 디렉토리는 **배포 가능한 수직 슬라이스 단위 구현 계획**의 모음이다. 각 문서는 다른 구현 에이전트(Codex 등)에게 작업을 넘기는 정본이며, 모두 `Status: DRAFT (pending approval)` — **실행 승인 전 코드 변경 없음**.
> 이 README는 오케스트레이터(계획 검토) 패스의 산출물로, **단일 슬라이스가 볼 수 없는 교차 의존·소유권 경계**를 고정한다. 슬라이스 문서와 충돌 시 **이 교차 계약이 우선**한다.

## 1. 슬라이스 카탈로그 & 상태

| 슬라이스                                            | ROADMAP    | 코드 현황                                    | 계획 문서                             |
| --------------------------------------------------- | ---------- | -------------------------------------------- | ------------------------------------- |
| DB→Postgres+pgvector, 인증 1차                      | Week1      | **구현됨**                                   | `week1-db-pgvector-auth.md`           |
| 업로드(Signed URL→GCS→큐)                           | Week1      | **구현됨**                                   | `week1-upload-slice.md`               |
| pYIN 실 오디오 지표                                 | Week2      | **구현됨**(문서는 DRAFT)                     | `week2-audio-metrics-slice.md`        |
| 약점 플래그(지표→임계→weakness_flags)               | Week2      | 미구현                                       | `week2-weakness-flags-slice.md`       |
| 추세 차트 SPA + /trends·/sessions + cross-site 인증 | Week2      | 미구현                                       | `week2-frontend-trend-chart-slice.md` |
| 관측성(Prom/Grafana/Loki + 큐·워커 지표)            | Week2      | 스택 **일부 로컬 존재**, k8s/워커지표 미구현 | `week2-observability-slice.md`        |
| 배포 백본(Terraform GKE + k8s 매니페스트)           | Week1 공백 | 미구현                                       | `infra-terraform-gke-slice.md`        |
| RAG 피드백(KB 임베딩 + 하이브리드 검색 + citation)  | Week3      | 미구현                                       | `week3-rag-feedback-slice.md`         |
| OAuth 2.1 구글(PKCE)                                | Week3      | 미구현                                       | `week3-oauth-google-slice.md`         |
| 세션 저널 + 자연어 Q&A(RAG/SQL 라우팅)              | Week4      | 미구현(컷 가능)                              | `week4-journal-nlqa-slice.md`         |
| 운영 하드닝(rate limit·Lifecycle·백업·2차 고도화)   | Week4      | 미구현                                       | `week4-hardening-ops-slice.md`        |
| 포트폴리오(README·다이어그램·데모·서사)             | Week4      | 미구현                                       | `week4-portfolio-slice.md`            |

## 2. 의존 순서 (DAG — 구현 권장 순서)

```
infra-terraform-gke ──┬─> week2-observability (k8s 위에 배포)
                      ├─> week2-frontend-trend-chart (GCS 정적 버킷·CORS 도메인)
                      └─> week4-hardening-ops (terraform/k8s 베이스 위에 확장)

week2-audio-metrics(완료) ──> week2-weakness-flags ──> week3-rag-feedback ──> week4-journal-nlqa
week2-frontend-trend-chart ──> week3-oauth-google (cross-site 쿠키/CORS 베이스)
모든 기능 슬라이스 ──> week4-portfolio (실 URL 데모·서사)
```

- **infra-terraform-gke 가 사실상 모든 배포형 슬라이스의 선행**이다. 로컬(kind/docker-compose)만으로 가능한 부분(weakness, rag 워커 로직, frontend 빌드·유닛)은 먼저 진행 가능하나, **실 배포·관측성·백업·Spot은 infra 슬라이스 이후**.
- weakness_flags → rag 는 **데이터 의존**(rag가 weakness_flags를 검색 쿼리 입력으로 읽음). weakness 마이그레이션이 rag 마이그레이션보다 먼저.

## 3. 교차 계약 (CROSS-SLICE CONTRACTS — 충돌 방지, 이 절이 우선)

### C-1. 인프라 디렉토리 소유권 경계 (`infra/terraform`, `infra/k8s`)

**소유자 = `infra-terraform-gke-slice.md`.** 이 슬라이스가 `infra/terraform/`(GKE 클러스터·default 노드풀·GCS 버킷·Artifact Registry·Workload Identity)와 `infra/k8s/`(Postgres StatefulSet·redis×2·API·worker-audio·migrate Job·Secret 베이스)를 **최초 생성**한다.

- `week4-hardening-ops-slice.md`는 이 베이스를 **확장만** 한다. 즉:
  - GCS 버킷 리소스를 새로 만들지 말고, infra가 만든 `google_storage_bucket`에 **`lifecycle_rule` 블록만 추가**.
  - GKE 클러스터/default 노드풀을 새로 만들지 말고, **Spot 노드풀(`google_container_node_pool`)만 추가**.
  - backup CronJob·worker Spot Deployment는 infra가 만든 `infra/k8s/` 구조 **안에** 둔다.
- `week2-observability-slice.md`는 `infra/k8s/observability/` 매니페스트를 **작성**하되, 실제 `kubectl apply`/배포는 infra 슬라이스 완료 후.
- **결과**: 두 슬라이스가 동시에 `providers.tf`/`gcs.tf`를 스캐폴딩하지 않는다. infra 먼저 머지되면 hardening은 import/확장 모드.

### C-2. CORS + cross-site 쿠키 정합 (API `src/`)

**소유자 = `week2-frontend-trend-chart-slice.md`** (cross-site를 처음 요구하는 슬라이스).

- 표준 env 키(이 이름만 사용, 신규 동의어 금지):
  - `WEB_ORIGIN` — CORS 허용 origin(콤마분리 다중 허용). **`WEB_APP_URL`로 중복 정의 금지.**
  - `COOKIE_SAMESITE`(`lax|none`), `COOKIE_SECURE`(bool) — refresh 쿠키 cross-site 분기.
- `app.setup.ts`의 `enableCors({ origin: WEB_ORIGIN, credentials: true })`는 **한 곳에서만** 호출.
- refresh 쿠키 세팅/해제(`setRefreshCookie`/`clearRefreshCookie`, SameSite/Secure env 분기)는 **공유 유틸 한 곳**(예: `src/auth/refresh-cookie.util.ts`). password 경로와 OAuth 콜백이 **같은 유틸**을 쓴다.
- `week3-oauth-google-slice.md` 조정사항:
  - 위 `WEB_ORIGIN`/`COOKIE_SAMESITE`/`COOKIE_SECURE`와 공유 쿠키 유틸을 **재사용**(자체 `WEB_APP_URL`·`REFRESH_COOKIE_CROSS_SITE` 신설 금지).
  - OAuth 고유 신규 키는 **`OAUTH_ALLOWED_RETURN_ORIGINS`(returnTo allowlist)·`GOOGLE_OAUTH_*`·`OAUTH_STATE_TTL_SEC`만**. `returnTo` 기본값은 `WEB_ORIGIN`의 첫 origin을 재사용.
- frontend 슬라이스가 oauth보다 먼저 머지되는 게 정상 순서(week2 → week3). 순서가 뒤바뀌면 먼저 가는 쪽이 이 표준 키로 베이스를 깔고 다른 쪽이 재사용.

### C-3. 마이그레이션 타임스탬프 단조 증가

현재 최신: `1782373300000-AddPitchMetrics`. 신규 마이그레이션(weakness_flags, CreateKbAndFeedback, AddOauthIdentities, 기타)은 **이 값보다 큰 유니크 타임스탬프**를 가지며, **데이터 의존 순서**(weakness_flags < CreateKbAndFeedback)를 타임스탬프로도 보장한다. 구현 시 충돌 방지를 위해 각 마이그레이션 생성 직전 `src/database/migrations/` 최신값 확인.

### C-4. 큐/스트림 네이밍

- `analysis:jobs` (audio, 기존) · `analysis:dlq`(hardening 신설) · `feedback:jobs`(rag 신설, `rag-workers` 그룹).
- worker-audio/worker-rag 는 **물리 분리된 스트림**. 컨슈머 그룹도 분리(ADR-003).
- 관측성 큐 길이 지표는 **API의 `StreamsQueueMetricsService`**(observability 결정)가 `redis-queue`에서 XLEN/XPENDING으로 노출. DLQ 길이도 같은 경로로 추가 권장.

### C-5. Python 워커 Dockerfile / 이미지

- `worker-audio/Dockerfile`은 **미존재 → `infra-terraform-gke-slice.md`가 최초 생성**(librosa/numba·`libsndfile1` 포함).
- `week2-observability-slice.md`는 그 Dockerfile/requirements에 `prometheus_client` + 메트릭 포트(8001) `EXPOSE`를 **추가만** 한다.
- `worker-rag/Dockerfile`은 `week3-rag-feedback-slice.md`가 자체 생성(worker-audio 패턴 미러).

## 4. 전역 스펙 드리프트 노트 (구현자 주의 — 실제 코드 ≠ PROJECT_SPEC)

- **`sessions.recorded_at` 부재**: PROJECT_SPEC §5는 `recorded_at`을 명시하나 실제 `Session` 엔티티엔 `created_at`/`updated_at`만 있음. 추세 x축은 `created_at` 사용(frontend 슬라이스 확정). 실 녹음시각 도입은 별도 스키마 슬라이스.
- **`voiced_ratio` 이중 정의**: 현재 RMS 기반이며 pYIN `voiced_flag`와 다름(week2-audio-metrics 명시). 정합은 후속.
- **임베딩 차원 = 3072**(text-embedding-3-large) → `vector(3072)` + **ANN 인덱스 미생성(정확 스캔)**으로 pgvector 2000차원 인덱스 한계 회피(rag 슬라이스 §차원/인덱스).
- **`analyzer_version` 스탬프**가 트렌드 무결성의 north star. 임계값/수식 변경 시 버전 상향(weakness·rag도 계승).
- **GCS 객체 키 드리프트**: ADR-006 문서는 `audio/{userId}/...`이나 실제 코드(`GcsStorageProvider`)는 **`users/{userId}/sessions/{sessionId}/recording{ext}`**. Lifecycle prefix·백업·정리 로직은 **실코드 키 기준**(hardening 슬라이스). ADR-006 문구 정합은 후속.

## 5. 검토(오케스트레이터) 패스 요약

- 9개 슬라이스 문서 모두 실제 코드 인용 기반·`week2-audio-metrics-slice.md` 포맷 정합 확인.
- 충돌 2건(C-1 인프라 소유권, C-2 CORS/쿠키 env 드리프트) 식별 → 본 README 교차 계약 + 해당 문서 정합 노트로 해소.
- 각 문서는 개별 Architect/Critic 검토 대기 상태. 실행 착수 전 본 README의 의존 순서를 따른다.
