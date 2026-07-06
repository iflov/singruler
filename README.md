# SingRuler

![CI](https://img.shields.io/badge/CI-GitHub%20Actions%20planned-lightgrey)
![Status](https://img.shields.io/badge/status-Week4%20portfolio%20docs-blue)

코인노래방 녹음을 업로드하면 객관 지표를 시계열로 분석하고, 발성 KB(RAG)를 근거로 세션별 피드백을 생성하는 멀티유저 보컬 분석 서비스입니다. 원곡 채점이 아니라 사용자 본인 세션의 추세와 약점 변화를 보는 데 집중합니다.

- 실 서비스 URL: 배포 확정 후 기입 예정
- 아키텍처 정본: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 결정 근거: [docs/adr/README.md](docs/adr/README.md)
- 포트폴리오 문서: [docs/portfolio/README.md](docs/portfolio/README.md)

## Architecture

아래 다이어그램은 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)의 구조를 포트폴리오용으로 추출한 것입니다. 원본 Mermaid 소스는 [docs/portfolio/architecture-diagram.mmd](docs/portfolio/architecture-diagram.mmd)에 있습니다.

```mermaid
flowchart TB
    FE["Next.js static SPA<br/>GCS hosting"]
    GCS["GCS<br/>audio, frontend, backups"]
    API["NestJS API<br/>auth, upload, sessions, feedback API"]
    RQ[("redis-queue<br/>analysis:jobs, feedback:jobs")]
    RS[("redis-session<br/>refresh token, cache")]
    PG[("Postgres 16 + pgvector<br/>sessions, metrics, KB, feedback")]
    AW["Python worker-audio<br/>librosa pYIN"]
    RW["Python worker-rag<br/>hybrid search + grounded generation"]
    OpenAI["OpenAI<br/>text-embedding-3-large"]
    Vertex["Vertex AI<br/>Gemini Flash"]
    OBS["Prometheus, Grafana, Loki"]

    FE -->|"REST"| API
    FE -->|"Signed URL PUT/GET"| GCS
    API -->|"issue signed URL"| GCS
    API -->|"XADD"| RQ
    API --> RS
    API --> PG
    RQ --> AW
    AW --> GCS
    AW --> PG
    RQ --> RW
    RW --> PG
    RW --> OpenAI
    RW --> Vertex
    API -.-> OBS
    AW -.-> OBS
```

## Core Flow

1. 로그인한 사용자가 API에서 Signed URL을 받고 브라우저가 GCS/fake-GCS에 녹음을 직접 업로드합니다.
2. API가 `analysis:jobs`에 작업을 넣으면 `worker-audio`가 pYIN 기반 지표와 `weakness_flags`를 저장합니다.
3. API의 피드백 요청이 `feedback:jobs`를 적재하면 `worker-rag`가 이를 소비해 `weakness_flags`를 검색 쿼리로 만들고, pgvector + `pg_trgm` 하이브리드 검색과 KB citation 검증을 거쳐 피드백을 저장합니다.
4. 웹 앱은 현재 로그인, 세션 목록/상세, 지표 추세 화면을 정적 export로 제공합니다. 업로드 화면과 피드백 카드 캡처는 배포 데모 전 남은 UI 작업입니다.

## Implementation Status

| Area                           | Status                                                                                               | Evidence                                                                                                        |
| ------------------------------ | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Auth + upload API              | Implemented                                                                                          | `src/auth`, `src/sessions`, `test/app.e2e-spec.ts`                                                              |
| Audio metrics + weakness flags | Implemented                                                                                          | `worker-audio`, `src/database/migrations/1782373300000-AddPitchMetrics.ts`, `1782374400000-AddWeaknessFlags.ts` |
| RAG feedback backend           | Implemented                                                                                          | `worker-rag`, `src/feedback`, `1782376600000-CreateKbAndFeedback.ts`                                            |
| Static web preview             | Implemented through login/sessions/trends                                                            | `apps/web/app/login`, `apps/web/app/sessions`, `apps/web/app/trends`                                            |
| GKE/Terraform/k8s manifests    | Implemented for cluster, API, worker-audio, backup, and observability; worker-rag Deployment pending | `infra/terraform`, `infra/k8s`, `infra/argocd`                                                                  |
| Public deployed demo GIF       | Pending deployment capture                                                                           | [docs/portfolio/demo-capture-guide.md](docs/portfolio/demo-capture-guide.md)                                    |

## Quick Start

Prerequisites: Docker, Node.js 24+, Corepack/Yarn, Python 3.11+ for direct worker runs.

```bash
cp .env.example .env
docker compose up -d --build
curl http://localhost:3000/v1/system/health
```

The compose stack starts Postgres+pgvector, redis (queue), redis-session, fake-GCS, the NestJS API, `worker-audio`, Prometheus, Grafana, and Loki. `worker-rag` is run as a direct Python process when testing feedback jobs locally:

```bash
python3 -m venv .venv-worker-rag
. .venv-worker-rag/bin/activate
pip install -r worker-rag/requirements.txt
PYTHONPATH=worker-rag WORKER_RAG_FAKE_PROVIDERS=1 WORKER_ONCE=true python -m worker_rag
```

For web-only local development:

```bash
cd apps/web
corepack yarn install
NEXT_PUBLIC_API_BASE_URL=http://localhost:3000 corepack yarn dev
```

## Deployment Shape

Infrastructure is declared under [infra/terraform](infra/terraform) and Kubernetes manifests live under [infra/k8s](infra/k8s). The intended production path is Terraform for GKE/GCS/IAM/Artifact Registry, then Kubernetes manifests or ArgoCD apps for the API, workers, observability, and backup CronJobs. In the current checkout, API, worker-audio, backup, and observability manifests are present; worker-rag still needs its deployment manifest before the full GKE RAG demo.

## Stack

| Layer         | Choice                                                 | ADR                                                     |
| ------------- | ------------------------------------------------------ | ------------------------------------------------------- |
| Orchestration | GKE Standard, phased default/Spot worker pools         | [ADR-001](docs/adr/ADR-001-deployment-orchestration.md) |
| API           | NestJS                                                 | [ADR-002](docs/adr/ADR-002-api-gateway.md)              |
| Queue         | Redis Streams for Node to Python jobs                  | [ADR-003](docs/adr/ADR-003-job-queue.md)                |
| Audio         | Python + librosa pYIN behind a port                    | [ADR-004](docs/adr/ADR-004-audio-pitch-extraction.md)   |
| Data          | self-host Postgres 16 + pgvector, Redis split by role  | [ADR-005](docs/adr/ADR-005-data-storage.md)             |
| Storage       | GCS signed URLs and lifecycle                          | [ADR-006](docs/adr/ADR-006-object-storage.md)           |
| Auth          | argon2id, JWT access, rotating refresh, OAuth 2.1 PKCE | [ADR-007](docs/adr/ADR-007-authentication.md)           |
| RAG           | OpenAI embeddings + Vertex Gemini generation           | [ADR-008](docs/adr/ADR-008-llm-embedding.md)            |
| Observability | Prometheus, Grafana, Loki                              | [ADR-009](docs/adr/ADR-009-observability.md)            |
| IaC/CD        | Terraform, GitHub Actions target, kubectl to ArgoCD    | [ADR-010](docs/adr/ADR-010-cicd-iac.md)                 |
| Frontend      | Next.js static export to GCS                           | [ADR-011](docs/adr/ADR-011-frontend.md)                 |

## Demo Media

The final README demo asset should be `docs/portfolio/assets/demo.gif` after a real local or GKE capture. The capture checklist, secret scan, teardown steps, and ffmpeg conversion commands are documented in [docs/portfolio/demo-capture-guide.md](docs/portfolio/demo-capture-guide.md). Until the deployed URL and upload/feedback-card UI are ready, this README intentionally links the guide instead of embedding a stale or fake GIF.
