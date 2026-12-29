# PROJECT_SPEC — vocal-log

> 도메인·기능·데이터 모델·파이프라인 스펙. 기술 결정의 근거는 [ADR](./adr/README.md), 전체 구조는 [ARCHITECTURE](./ARCHITECTURE.md).

## 0. 한 줄 요약

코인노래방 녹음을 업로드하면 객관 지표를 시계열로 분석하고, 발성 KB(RAG) 근거로 세션별 피드백을 생성하는 **멀티유저 서비스**. 지금은 공개 환경 없이 로컬 Docker Compose로 실행한다([ADR-001 개정](./adr/ADR-001-deployment-orchestration.md)).

## 1. 제품 결정

### 1-1. "원곡 대비 채점"을 하지 않는 이유

원곡의 ground-truth 멜로디 확보가 (저작권·데이터 접근·보컬 분리) 막힌다. → **레퍼런스 없는 자기 시계열 분석**으로 전환. 측정 일관성만 있으면 추세는 잡힌다.

### 1-2. 두 레이어 (차별점)

**오디오 = "무슨 일이 일어났는가"(지표)** → **RAG = "그래서 뭘 해야 하는가"(근거 해석)**. 객관 지표 + 주관 저널 융합이 유니크 포인트.

### 1-3. 멀티유저 서비스

여러 사용자가 쓰는 공개 서비스를 기준으로 설계했고 2026-07-13에 공개 환경에서 검증했다. 지금은 로컬에서만 실행하지만 이 기준은 유지한다. 사용자별 데이터 격리(인증), 오디오 수명주기 관리, rate limit, 관측성, 운영 자동화가 모두 실제로 필요 → 인프라 선택이 과설계가 아니라 정당화됨.

## 2. 아키텍처 (요약)

`Next 정적 SPA` → `NestJS API` → `Redis Streams` → `Python 워커` → `Postgres+pgvector` → `RAG 워커(로컬 Ollama: bge-m3 임베딩 + Gemma 4 생성)`. 오디오는 Signed URL로 올리며 로컬에서는 fake-gcs-server가 GCS를 대신한다. 관측성 Prometheus/Grafana/Loki. 로컬에서는 웹을 뺀 서비스를 Docker Compose로 실행하고 웹은 `yarn dev`로 띄운다. Compose의 RAG 기본값은 모델을 부르지 않는 fake provider이며, 로컬 모델을 쓰려면 맥에서 Ollama를 따로 띄우고 [설정](../worker-rag/README.md#로컬-모델-실행)을 바꾼다. 상세는 ARCHITECTURE.md.

## 3. 오디오 지표 (세션 단위 집계, 시계열)

CREP… 대신 **pYIN**으로 f0 추출(ADR-004), confidence 필터.

| 지표                           | 정의                                                                                                                      |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| pitch_stability_cents          | 0.5초 이상 이어진 음마다 직선 추세를 뺀 표준편차(cents)를 구해 길이로 가중한 중앙값. 낮을수록 안정, 그런 음이 없으면 null |
| vibrato_rate_hz / extent_cents | 비브라토 주기 / 진폭                                                                                                      |
| f0_min_hz / f0_max_hz          | 음역(robust min/max)                                                                                                      |
| voiced_ratio                   | 발성 프레임 비율                                                                                                          |
| dynamic_range_db               | 다이내믹스 폭                                                                                                             |
| longest_sustain_s              | 한 음 안에서 음높이 폭이 220센트를 넘지 않고 이어진 가장 긴 시간                                                          |
| duration_s                     | 세션 길이                                                                                                                 |

`pitch_stability_cents`와 `longest_sustain_s`의 정의는 `analyzer_version` `pyin-2`부터다. `pyin-1` 값은 계산 방법이 달라 비교하지 않는다. 바꾼 이유와 한계는 [ADR-004](./adr/ADR-004-audio-pitch-extraction.md#음-단위-지표-2026-12-29-pyin-2)에 있다.

지표 → 임계값 규칙 → `weakness_flags`(예: `unstable_sustain`, `high_range_regression`) → RAG 검색 쿼리 입력.

## 4. RAG (ADR-008)

- KB 소스: **보컬 기법 노트**(피드백 근거) + **세션 저널**(주관, 객관 지표와 융합). Obsidian 마크다운으로 작성.
- 파이프라인: KB 청킹 → bge-m3 임베딩(1024차원) → pgvector. 피드백 시 weakness_flags → 검색(벡터 + pg_trgm 하이브리드) → Gemma 4 생성(citation 필수). 모델은 provider 설정으로 바꿀 수 있다.
- **RAG vs SQL 분리**: "어떻게 연습?"=RAG / "가장 안정적 세션은?"=SQL. 라우팅으로 분기.
- 할루시네이션 가드: 유사도 임계값 미만이면 LLM 스킵 + "근거 없음".

## 5. 데이터 모델 (PostgreSQL + pgvector)

```sql
-- 사용자/인증 (ADR-007)
users(id, email, password_hash NULLABLE, created_at)
oauth_identities(user_id FK, provider, provider_user_id)
token_families(id, user_id FK, created_at, revoked_at, revoke_reason)
auth_events(id, user_id FK, type, ip, user_agent, family_id, created_at)

-- 세션/지표
sessions(id, user_id FK, recorded_at, source_object_key, duration_s, status, created_at)
session_metrics(session_id FK, pitch_stability_cents, vibrato_rate_hz, vibrato_extent_cents,
                f0_min_hz, f0_max_hz, voiced_ratio, dynamic_range_db, longest_sustain_s, raw jsonb)
weakness_flags(id, session_id FK, tag, severity, evidence jsonb)

-- RAG
kb_documents(id, source_path, title, type, updated_at)   -- technique | journal
kb_chunks(id, doc_id FK, chunk_index, content, embedding vector(N))
feedback(id, session_id FK, body, model, created_at)
feedback_citations(feedback_id FK, chunk_id FK)
```

> 토큰/세션은 `redis-session`, 잡 큐는 `redis-queue`(ADR-005). 영속 감사만 Postgres.

## 6. API (NestJS) — 응답 `{ code, message, data }`

| Method | Path                                                           | 설명                                   |
| ------ | -------------------------------------------------------------- | -------------------------------------- |
| POST   | /auth/register, /auth/login, /auth/refresh, /auth/oauth/google | 인증 (ADR-007)                         |
| POST   | /sessions/upload-url                                           | 업로드용 Signed URL 발급 (ADR-006)     |
| POST   | /sessions                                                      | 업로드 완료 알림 → 세션 생성 + 잡 적재 |
| GET    | /sessions, /sessions/:id, /sessions/:id/metrics                | 조회(소유자 검증)                      |
| GET    | /trends?metric=                                                | 지표 시계열                            |
| GET    | /sessions/:id/feedback / POST 재생성                           | RAG 피드백                             |
| POST   | /kb/reindex                                                    | KB 재임베딩                            |
| POST   | /ask                                                           | 자연어 질의(RAG+SQL 라우팅)            |

## 7. MVP 범위

**포함**: 인증 → 업로드(Signed URL) → 지표 → 추세 차트 → 약점 → RAG 피드백, 로컬 Compose 실행. 관측성·CI 기본.
**제외(나중)**: S3 다중화, 비브라토 정밀, 트레이싱, 공개 배포(GKE·ArgoCD·Spot 풀), 자연어 Q&A 고도화.

> 일관 원칙: "오디오 분석 + RAG가 따로 노는 두 데모"처럼 보이지 않게, **지표→약점→근거 피드백** 한 줄 서사를 항상 우선.
