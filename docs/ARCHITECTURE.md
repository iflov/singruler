# SingRuler 시스템 아키텍처

SingRuler는 사용자가 직접 녹음한 음원을 객관 지표로 분석하고, 발성 KB의 출처가 붙은 연습 피드백으로 연결한다. 원곡 대비 채점이 아니라 같은 사용자의 세션 추세를 본다.

> 이 문서는 2026-07-13 저장소 구현을 기준으로 하며, RAG 모델과 배포 상태는 2026-12-29에 맞춰 고쳤다. 로컬 Compose 흐름을 검증했고, 공개 GKE 환경은 2026-07-13에 검증한 뒤 지금은 운영하지 않는다. 결정 근거는 [ADR 목록](adr/README.md)에 있다.

## 구조

포트폴리오용 동일 Mermaid 원본은 [architecture-diagram.mmd](portfolio/architecture-diagram.mmd)에 있다.

```mermaid
flowchart TB
    WEB["Next.js static web"]
    GCS["GCS / fake-GCS audio"]
    API["NestJS API"]
    RQ[("redis-queue")]
    RS[("redis-session")]
    PG[("Postgres + pgvector")]
    WA["worker-audio / pYIN"]
    WR["worker-rag / grounded feedback"]
    LLM["Ollama 로컬 모델<br/>bge-m3 · Gemma 4 26B"]
    OBS["Prometheus · Grafana · Loki"]

    WEB --> API
    WEB -->|"signed PUT"| GCS
    API --> GCS
    API --> RQ
    API --> RS
    API --> PG
    RQ --> WA
    WA --> GCS
    WA --> PG
    RQ --> WR
    WR --> PG
    WR --> LLM
    API -.-> OBS
    WA -.-> OBS
```

## 업로드 → 분석 → 피드백

1. 웹이 `POST /v1/sessions/upload-url`로 사용자 소유 세션과 Signed URL을 받는다.
2. 브라우저가 API를 거치지 않고 최대 50 MiB 오디오를 GCS에 단일 사용 PUT한 뒤 `POST /v1/sessions`로 완료를 확인한다. API는 GCS metadata의 크기와 content type을 다시 검증한다.
3. API가 세션의 `uploaded` 전이와 `analysis.requested` outbox 이벤트를 한 Postgres 트랜잭션에 저장한다. publisher는 이벤트를 `analysis:jobs`에 XADD하고 실패 시 backoff 재시도한다.
4. `worker-audio`가 consumer group으로 읽어 최대 10분 오디오의 pYIN 지표와 `weakness_flags`, outbox 처리 영수증을 같은 트랜잭션 경계에서 저장하고 ACK한다. transient 실패는 reclaim하고 재시도 소진 후에만 세션을 `failed`로 전이해 DLQ로 보낸다. 읽을 수 없거나 길이 제한을 넘은 오디오는 재시도와 DLQ 없이 첫 시도에서 `failed`로 끝낸다.
5. 웹의 피드백 요청은 `feedback:jobs`로 분리된다.
6. `worker-rag`는 약점 플래그를 query로 만들고 vector + trigram 후보를 RRF로 합친다.
7. 최고 cosine이 기준(bge-m3 `0.53`, 모델별 기본값은 `worker_rag/config.py`) 미만이면 생성 호출 없이 `no_evidence`를 저장한다.
8. 생성 결과의 citation id가 검색된 chunk id와 교집합일 때만 grounded feedback을 저장한다.

## 경계와 책임

| 컴포넌트      | 책임                                                         | 현재 검증                                     |
| ------------- | ------------------------------------------------------------ | --------------------------------------------- |
| Next.js web   | 회원가입, 업로드, polling, 지표/약점/feedback/citation/추세  | Vitest, typecheck, lint, static build         |
| NestJS API    | 인증, 소유권, Signed URL, 세션·피드백 API, health/metrics    | unit + Postgres/Redis/fake-GCS E2E            |
| worker-audio  | 오디오 다운로드, pYIN, 약점 규칙, reclaim/DLQ                | 합성 신호 37 tests + Compose                  |
| worker-rag    | KB reindex, hybrid search, gates, feedback 저장, reclaim/DLQ | 29 tests + Compose grounded smoke             |
| Postgres      | 사용자·세션·지표·KB·citation 감사 데이터                     | migration + E2E                               |
| Redis queue   | Node↔Python 비동기 작업                                      | 두 stream의 queue/pending metric 포함         |
| Redis session | refresh token rotation 검증과 cache                          | auth tests/E2E                                |
| GKE/GCS       | 공개 실행·오디오/정적 웹/백업                                | 2026-07-13 공개 환경 검증, 현재 운영하지 않음 |

## 핵심 기술 결정과 트레이드오프

- Redis Streams: Node와 Python 사이 최소 공통 큐다. RabbitMQ 운영면을 추가하지 않는 대신 reclaim/DLQ를 직접 책임진다. DB→Redis dual-write는 transactional outbox로 유실을 막고, 워커 영수증으로 at-least-once 중복의 효과를 멱등하게 만든다.
- Signed URL: API 메모리와 네트워크를 큰 파일에서 분리한다. 대신 bucket CORS와 만료·소유권 계약을 정확히 맞춰야 한다.
- self-host Postgres + pgvector: 한 DB에서 운영과 검색을 설명할 수 있다. 관리형 DB보다 백업·복구·PVC 운영 부담이 크다.
- pYIN: CPU에서 재현 가능한 합성 신호 테스트가 쉽다. 실제 노이즈·다성 환경 성능은 CREPE 교체 trigger로 남긴다.
- similarity/citation gate: 답변률보다 근거 정합을 우선한다. KB가 빈약하면 `no_evidence`가 늘어난다.
- 정적 Next.js: 프론트 Pod/SSR 비용을 없앤다. cross-origin cookie/CORS, GCS 앞단 HTTPS/DNS 구성이 필요하다.
- 로컬 Docker Compose: 클라우드 비용 없이 전체 흐름을 돌리고 로컬 Ollama에 바로 닿는다. 대신 오토스케일, Spot 회수, GCS의 서명 검사와 자동 삭제는 확인할 수 없다. GKE Standard는 2026-07-13에 검증했지만 비용 때문에 운영하지 않는다.

## 관측성과 오류 처리

- API: 전역 response envelope/exception filter, Pino stdout, `/v1/system/health`, `/v1/system/metrics`.
- 큐: `analysis:jobs`와 `feedback:jobs`의 length/pending gauge.
- worker-audio: 처리·실패·duration Prometheus metrics, pending reclaim, DLQ.
- worker-rag: 구조화 로그, pending reclaim, DLQ. 전용 duration metric은 남은 작업이다.
- Kubernetes: API probe, Postgres/Redis probe, rollout 순서, backup CronJob failure alert.

Loki 매니페스트만으로 GKE stdout 수집이 완성되지는 않는다. Alloy/Promtail 같은 수집 경로는 공개 배포 전 남은 운영 항목이다.

## 실행과 배포 상태

지금은 로컬 Docker Compose로 실행한다([실행 방법](../README.md#로컬-실행), [ADR-001 개정](adr/ADR-001-deployment-orchestration.md)). Compose가 API, 두 워커, Postgres, Redis 2개, fake-gcs-server, Prometheus·Grafana·Loki를 띄우고, 웹은 `apps/web`에서 따로 띄운다. Compose의 RAG 기본값은 모델을 부르지 않는 fake provider이며, 로컬 모델을 쓰려면 맥에서 Ollama를 따로 띄우고 [설정](../worker-rag/README.md#로컬-모델-실행)을 바꾼다. 멈출 때는 `docker compose stop`을 쓴다. `docker compose down`은 올린 녹음을 지운다([명령별 차이](../README.md#로컬-실행)).

GKE용 배포 파일은 기존 클러스터를 전제로 하며 보관만 한다. Terraform은 GCS와 Spot worker pool을 관리하고, Kubernetes는 stateful dependencies부터 migration, API, 두 worker, 관측성까지 선언한다. 2026-07-13에 공개 GKE 환경으로 배포해 수직 흐름을 검증했고([검증 기록](verification/portfolio-readiness-2026-07-13.md)), 지금은 운영하지 않는다. 따라서 “GKE에서 운영 중”이 아니라 “공개 GKE 배포를 검증했고 현재는 로컬에서 실행”이 정확한 표현이다. 지금은 클러스터가 없고 GCP 결제 연결도 끊었으므로, 다시 배포하려면 둘을 먼저 준비한다. GKE 워커는 로컬 Ollama에 닿지 않으므로 [ADR-008](adr/ADR-008-llm-embedding.md)에 적은 worker-rag 설정을 먼저 정해야 한다.
