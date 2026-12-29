# SingRuler

코인노래방에서 직접 녹음한 음원을 업로드하면 pYIN 기반 지표와 약점 변화를 분석하고, 발성 지식베이스의 출처가 붙은 연습 피드백을 제공하는 멀티유저 서비스입니다. 원곡 점수 대신 사용자 자신의 세션 추세를 봅니다.

> 현재 상태: 공개 환경은 운영하지 않으며 로컬 Docker Compose로 실행합니다. 2026-07-13에는 공개 GKE 환경에서 회원가입 → GCS 업로드 → pYIN 분석 → RAG 피드백/citation 수직 흐름을 검증했습니다(당시 RAG는 deterministic fake provider). 지금 RAG는 로컬 Ollama 모델(임베딩 bge-m3, 생성 Gemma 4 26B)로 동작하며, 모델을 부르지 않는 fake provider가 Compose 기본값입니다.

- 공개 웹/API: 미배포. 2026-07-13 검증 당시의 주소는 접속되지 않습니다(2026-12-29 확인)
- 2026-07-13 검증 근거: [포트폴리오 준비 상태](docs/verification/portfolio-readiness-2026-07-13.md)
- 아키텍처 정본: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 기술 결정: [ADR 목록](docs/adr/README.md)
- 포트폴리오 산출물: [docs/portfolio/README.md](docs/portfolio/README.md)

## 핵심 사용자 흐름

1. 이메일로 회원가입·로그인합니다.
2. 브라우저가 API에서 Signed URL을 받고 음원을 GCS 또는 로컬 fake-GCS에 직접 PUT합니다.
3. API가 `analysis:jobs`를 적재하고 `worker-audio`가 pYIN 지표와 `weakness_flags`를 Postgres에 저장합니다.
4. 사용자가 피드백을 요청하면 API가 `feedback:jobs`를 적재합니다.
5. `worker-rag`가 pgvector + `pg_trgm` 검색, 유사도 gate, citation 교집합 검증을 거쳐 피드백을 저장합니다.
6. 웹에서 전체 지표, 약점, 피드백 본문과 KB 출처, 세션 추세를 확인합니다.

## 실제 구현 아키텍처

실선은 검증한 데이터 흐름입니다. API·큐·워커·저장소는 2026-07-13 공개 GKE 환경에서, Ollama 경로는 로컬 Compose에서 확인했습니다. OpenAI/Vertex는 설정으로 고를 수 있지만 실제 호출은 검증하지 않아 점선으로 구분합니다. 원본 Mermaid는 [architecture-diagram.mmd](docs/portfolio/architecture-diagram.mmd)에 있습니다.

```mermaid
flowchart TB
    WEB["Next.js 정적 웹<br/>회원가입 · 업로드 · 결과 · citation · 추세"]
    GCS["GCS<br/>사용자 오디오"]
    API["NestJS API<br/>인증 · 소유권 · Signed URL · 세션 · 피드백"]
    RQ[("redis-queue<br/>analysis:jobs · feedback:jobs")]
    RS[("redis-session<br/>refresh 회전 · 캐시")]
    PG[("Postgres 16 + pgvector<br/>세션 · 지표 · KB · 피드백")]
    AUDIO["worker-audio<br/>librosa pYIN · weakness rules"]
    RAG["worker-rag<br/>hybrid search · similarity/citation gates"]
    OLLAMA["Ollama 로컬 모델<br/>bge-m3 · Gemma 4 26B"]
    FAKE["deterministic fake provider<br/>Compose 기본값"]
    OPENAI["OpenAI embedding<br/>선택 가능 · 실제 호출 미검증"]
    VERTEX["Vertex Gemini<br/>선택 가능 · 실제 호출 미검증"]
    OBS["Prometheus · Grafana · Loki<br/>GKE 배포 · stdout 수집 경로 보강 대기"]

    WEB -->|"REST + refresh cookie"| API
    WEB -->|"Signed PUT"| GCS
    API -->|"Signed URL"| GCS
    API -->|"XADD"| RQ
    API --> RS
    API --> PG
    RQ -->|"XREADGROUP analysis"| AUDIO
    AUDIO --> GCS
    AUDIO -->|"metrics + flags"| PG
    RQ -->|"XREADGROUP feedback"| RAG
    RAG --> PG
    RAG --> OLLAMA
    RAG --> FAKE
    RAG -.-> OPENAI
    RAG -.-> VERTEX
    API -.-> OBS
    AUDIO -.-> OBS
```

## 로컬 실행

사전 요구사항: Docker, Node.js 24+, Corepack/Yarn.

```bash
[ -f .env ] || cp .env.example .env
docker compose up -d --build
docker compose run --rm worker-rag python -c "from worker_rag.config import load_config; from worker_rag.reindex import run; print(run(load_config()))"
curl http://localhost:3000/v1/system/health
```

첫 줄은 `.env`가 없을 때만 새로 만듭니다. 직접 바꾼 `.env`를 `.env.example`로 덮어쓰면 Ollama 설정과 OAuth 값이 사라집니다.

`migrate` 서비스가 빈 Postgres에도 migration을 먼저 적용한 뒤 API와 두 Python worker를 시작합니다. 로컬 `worker-rag`는 외부 API 비용이 없는 fake provider를 기본 사용하며, 저장소의 자체 작성 [demo KB](kb/)를 검색합니다. 로컬 모델로 피드백을 만들려면 [worker-rag 로컬 모델 실행](worker-rag/README.md#로컬-모델-실행)을 따릅니다. 지금 어느 쪽으로 만들었는지는 웹의 피드백 카드에 나오는 모델 이름으로 확인합니다. `fake`면 모델을 부르지 않은 결과입니다.

웹 실행:

```bash
cd apps/web
corepack yarn install --frozen-lockfile
NEXT_PUBLIC_API_BASE_URL=http://localhost:3000 corepack yarn dev
```

브라우저에서 `http://localhost:3002`를 열고 회원가입 → 업로드 → 분석 → 피드백 → 출처 흐름을 확인합니다.

멈출 때는 `docker compose stop`을 씁니다. 올린 녹음은 볼륨이 아니라 fake-gcs-server 컨테이너 안에 있어서 컨테이너를 지우면 함께 사라집니다.

| 명령                     | 녹음   | DB     | Redis(로그인, 대기 중인 작업, DLQ) |
| ------------------------ | ------ | ------ | ---------------------------------- |
| `docker compose stop`    | 남음   | 남음   | 남음                               |
| `docker compose down`    | 사라짐 | 남음   | 이어지지 않음                      |
| `docker compose down -v` | 사라짐 | 사라짐 | 사라짐                             |

`stop`으로 멈춘 것은 `docker compose start`로 다시 켭니다. fake-gcs-server의 설정이나 이미지가 바뀐 뒤 `docker compose up`을 하면 컨테이너를 새로 만들어 이때도 녹음이 사라집니다.

## Fresh 검증 결과

2026-07-13 기준:

| 검증                                             |                                                                                                     결과 |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------: |
| NestJS unit                                      |                                                                              36 suites, 231 tests passed |
| API/Postgres/Redis/fake-GCS E2E                  |                                                                                          13 tests passed |
| worker-audio                                     |                                                                                          37 tests passed |
| worker-rag                                       |                                                                   29 passed, 4 environment-gated skipped |
| apps/web                                         |                                                                                          19 tests passed |
| lint / typecheck / root build / web static build |                                                                                                   passed |
| Compose RAG reindex + feedback                   |                                                                 4 docs indexed, grounded citation stored |
| 로컬 사용자 수직 흐름                            |                                회원가입 → Signed upload → 분석 → grounded/no-evidence → citation UI 확인 |
| 오류 처리 smoke                                  |                               누락 객체 작업 4회 delivery 후 `analysis:dlq`, 두 consumer group pending 0 |
| Compose, Kustomize, Terraform fmt/validate       |                                                                                                   passed |
| 공개 HTTPS                                       |                                                            web 200 (`0.115s`), API health 200 (`0.050s`) |
| GKE rollout                                      |       API, Postgres, Redis 2개, worker 2개, observability Running; migration Completed; Pending/Failed 0 |
| 공개 수직 E2E                                    | 13초: register 201 → login 200 → GCS PUT 200 → confirm 200 → analyzed → feedback 202 → grounded citation |
| Redis Streams drain                              |                                   `analysis:jobs`, `feedback:jobs` consumer group 모두 pending 0 / lag 0 |
| Backup/restore drill                             |                       9,489-byte gzip SQL 생성·임시 DB 복원·public tables 12개 검증 후 임시 DB 삭제 완료 |

재현 명령은 [검증 스택](docs/verification/portfolio-readiness-2026-07-13.md)과 CI workflow에 있습니다. RAG gate·오프라인 지연·비용 산식은 [RAG 평가 기록](docs/verification/rag-evaluation-latency-cost.md)에 분리했습니다.

## 배포 패키지

- `infra/k8s`: Namespace, Postgres, Redis 2개, migration Job, API, worker-audio, worker-rag, backup, observability.
- `scripts/deploy-k8s.sh`: stateful dependency → Redis 큐 길이 및 producer 중단 조건 확인 → migration → API rollout → workers rollout 확인 → Prometheus 설정 갱신과 Secret 사전 조건을 강제합니다.
- `infra/terraform`: Spot worker pool, audio/web/backup GCS, 정적 웹용 글로벌 HTTPS LB/CDN/인증서를 관리합니다. 이번 배포의 Terraform 변경 결과는 `11 added / 0 changed / 0 destroyed`였고 web/API 인증서가 모두 `Active`임을 확인했습니다.
- `scripts/deploy-web.sh`: Next.js static export를 Terraform-managed web bucket으로 동기화합니다.
- `.github/workflows/ci.yml`: API, web, 두 worker와 세 컨테이너 이미지를 검증합니다. 실제 push/deploy 단계는 credential 구성 전까지 넣지 않았습니다.

GKE 클러스터, Artifact Registry, GSA/Workload Identity, GCS buckets와 load balancer를 실제 생성해 2026-07-13에 `asia-northeast3-a`에서 서비스를 검증했습니다. 지금은 클러스터가 없고 GCP 결제 연결도 끊었습니다. 다시 배포하려면 결제 연결과 클러스터부터 새로 준비하고(`infra/terraform`은 클러스터를 만들지 않습니다) [ADR-008](docs/adr/ADR-008-llm-embedding.md)에 적은 worker-rag 설정을 정해야 합니다. 운영 Secret과 project 식별자는 문서에 기록하지 않습니다.

## 포트폴리오 자료

- [60~90초 데모 시나리오](docs/portfolio/demo-capture-guide.md)
- [아키텍처 Mermaid 원본](docs/portfolio/architecture-diagram.mmd)
- [문제·해법·기술 결정·트레이드오프](docs/portfolio/portfolio-narrative.md)
- [RAG 평가·지연·비용](docs/verification/rag-evaluation-latency-cost.md)
- [7월 MVP 계획](docs/plans/july-portfolio-mvp.md)

## 남은 위험

- 로컬 모델의 평가 입력이 적습니다(생성 18건, 검색 24건, KB 문서 4개). 결과와 한계는 [ADR-008](docs/adr/ADR-008-llm-embedding.md)에 있습니다. 응답 시간 p50/p95는 아직 측정하지 않았습니다.
- 로컬 모델을 쓰면 피드백은 Ollama가 켜져 있을 때만 생성됩니다. 꺼져 있으면 잡이 재시도되고 한도를 넘으면 DLQ로 갑니다.
- OpenAI/Vertex 실제 호출은 검증하지 않았습니다. 2026-07-13 공개 E2E의 `gemini-2.5-flash` 모델 필드는 fake provider 구성값이며 실제 Gemini 호출 증거가 아닙니다.
- Google OAuth callback은 공개 환경에서 아직 검증하지 않았습니다.
- worker-rag는 로그·DLQ·queue gauge가 있으나 전용 처리시간 Prometheus metric은 아직 없습니다.
- Loki 매니페스트는 있지만 GKE stdout을 수집하는 경로는 아직 검증하지 않았습니다.
- 60~90초 데모 GIF/영상 캡처가 남았습니다.
