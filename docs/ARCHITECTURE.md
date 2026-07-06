# vocal-log — 시스템 아키텍처

코인노래방 녹음을 업로드하면 **객관 지표를 시계열로 분석**하고, 발성 지식베이스(RAG)를 근거로 **세션별 피드백을 생성**하는 셀프 보컬 분석 서비스. 멀티유저 공개 서비스이며 GKE 위에서 운영한다.

> 상세 결정 근거는 [ADR 목록](./adr/README.md) 참조. 이 문서는 전체가 어떻게 맞물리는지를 본다.

---

## 1. 한눈에 보는 구조

```mermaid
flowchart TB
    subgraph Client["클라이언트"]
        FE["Next.js 정적 SPA<br/>(GCS 호스팅, ADR-011)"]
    end

    subgraph GCP["GCP"]
        GCS["GCS 버킷<br/>오디오 + FE + 백업<br/>(ADR-006)"]
        Vertex["Vertex AI<br/>Gemini 생성 (ADR-008)"]

        subgraph GKE["GKE Standard 클러스터 (ADR-001)"]
            API["NestJS API<br/>인증·업로드·조회<br/>(ADR-002/007)"]
            RQ[("redis-queue<br/>Streams (ADR-003/005)")]
            RS[("redis-session<br/>토큰·캐시 (ADR-005/007)")]
            PG[("Postgres + pgvector<br/>StatefulSet (ADR-005)")]
            subgraph SpotPool["Spot 워커 풀 (2차, ADR-001)"]
                AW["Python 오디오 워커<br/>pYIN (ADR-004)"]
                RW["RAG 피드백 워커<br/>(ADR-008)"]
            end
            OBS["Prometheus·Grafana·Loki<br/>(ADR-009)"]
        end
    end

    OpenAI["OpenAI<br/>임베딩 (ADR-008)"]

    FE -->|"Signed URL"| GCS
    FE -->|"REST"| API
    API -->|"analysis/feedback jobs"| RQ
    API --> RS
    API --> PG
    API -.->|"발급"| GCS
    RQ --> AW
    AW --> PG
    RQ --> RW
    RW --> PG
    RW --> OpenAI
    RW --> Vertex
    API -.-> OBS
    AW -.-> OBS
```

## 2. 핵심 흐름: 업로드 → 분석 → 피드백

1. **업로드**: 클라이언트가 API에서 업로드용 Signed URL을 받아 GCS에 직접 PUT (ADR-006). 완료 후 API에 알림 → `sessions` 생성 + `analysis:jobs` 적재 (ADR-003).
2. **분석**: Python 워커(Spot 풀)가 스트림 소비 → pYIN으로 지표 추출 (ADR-004) → `session_metrics`·`weakness_flags` 저장.
3. **피드백(RAG)**: API가 `POST /sessions/:id/feedback` 요청을 `feedback:jobs`에 적재 → RAG 워커가 weakness_flags로 검색 쿼리 생성 → pgvector 유사도 검색(임베딩=OpenAI) → Gemini(Vertex)로 근거 인용 피드백 생성 (ADR-008) → `feedback` 저장. 유사도 임계값 미만이면 LLM 호출 스킵.
4. **조회**: 프론트는 현재 로그인·세션·지표 추세 화면을 제공한다. 피드백 카드와 업로드 화면은 포트폴리오 데모 캡처 전 남은 UI 작업이다. 오디오 재생은 다운로드 Signed URL 흐름을 따른다.

## 3. 두 레이어의 역할 분리 (제품 정체성)

> **오디오 파이프라인 = "무슨 일이 일어났는가"(지표)** → **RAG = "그래서 뭘 해야 하는가"(근거 있는 해석)**

원곡 대비 채점이 아니라 **자기 시계열 추세 분석**이 목표(레퍼런스 멜로디 확보 불가 회피). 객관 지표 + 주관 저널을 RAG로 융합하는 것이 차별점.

## 4. 컴포넌트 ↔ 비용 ↔ 클러스터 부담

| 컴포넌트                    | 위치             | 클러스터 메모리 | 비용                  |
| --------------------------- | ---------------- | --------------- | --------------------- |
| NestJS API                  | GKE default 풀   | 사용            | 노드 비용에 포함      |
| Python 워커(오디오/RAG)     | GKE Spot 풀(2차) | 사용(저렴)      | Spot 60~91%↓          |
| Postgres+pgvector           | GKE StatefulSet  | **사용(큼)**    | self-host(무료, 학습) |
| redis-queue / redis-session | GKE              | 사용(작음)      | 무료                  |
| Prometheus·Grafana·Loki     | GKE              | 사용            | 무료(Loki 저장은 GCS) |
| ArgoCD(2차)                 | GKE              | 사용            | 무료                  |
| **프론트(Next 정적)**       | **GCS**          | **0**           | 사실상 0              |
| 오디오/백업                 | GCS              | 0               | 저장량 비례(소액)     |
| 임베딩/생성                 | 외부 API/Vertex  | 0               | 피드백 1건 ~1원대     |

예산 상한 ~₩100,000/월. 컨트롤플레인 무료(GKE 크레딧), 노드 1대 + LB ≈ ₩95k. Spot 워커 풀·LB 최소화로 방어.

## 5. 단계적 진화 (1차 MVP → 2차 고도화)

| 영역               | 1차 (MVP)                      | 2차 (고도화)                           |
| ------------------ | ------------------------------ | -------------------------------------- |
| 노드 풀 (ADR-001)  | 단일 풀                        | Spot worker 풀 분리 + taint/toleration |
| CD (ADR-010)       | GitHub Actions `kubectl apply` | ArgoCD GitOps                          |
| 트레이싱 (ADR-009) | 보류(OTel 여지)                | OpenTelemetry 추가                     |

## 6. 측정 후 재결정 (교체 트리거)

- 피치: pYIN → CREPE (재현성·합성 신호 정확도)
- 임베딩: OpenAI → BGE-M3/Solar (Recall@k)
- DB: self-host → Cloud SQL (운영 부담; pgvector 지원·dump→import 확인됨)

## 7. 출발점

`iflov/barebones` NestJS 스캐폴드 기반. 이미 포함: 전역 Validation/Exception/Response(표준 포맷 `{ code, message, data }`), Redis/Cache/BullMQ, Prometheus(`prom-client`)·pino·**pino-loki**, Health Check, Swagger, Auth 시작점, Docker Compose. **교체 필요**: 기본 DB MariaDB → Postgres+pgvector (ADR-005).
