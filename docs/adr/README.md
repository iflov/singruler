# Architecture Decision Records (ADR)

vocal-log의 모든 핵심 기술 결정을 기록한다. 각 ADR은 **컨텍스트 → 결정 → 대안 → 트레이드오프 → 한 줄 요약(면접용)** 형식.

> 설계 전반에 일관되게 작동한 두 판단 기준:
>
> - **적정 규모(right-sizing)**: 도메인이 정당화 못 하는 기술은 넣지 않는다 (예: RabbitMQ·트레이싱 보류).
> - **단계적 진화(phased)**: 1차는 단순하게, 안정화 후 고도화 (예: 노드 풀, CD).

## 결정 목록

| #                                            | 결정                | 선택                                                                      | 상태                      |
| -------------------------------------------- | ------------------- | ------------------------------------------------------------------------- | ------------------------- |
| [001](./ADR-001-deployment-orchestration.md) | 배포·오케스트레이션 | 로컬 Docker Compose로 실행 (GKE Standard는 다시 배포할 때의 설계)         | Accepted, 2026-12-29 개정 |
| [002](./ADR-002-api-gateway.md)              | API 게이트웨이      | NestJS (Fastify 어댑터 여지)                                              | Accepted                  |
| [003](./ADR-003-job-queue.md)                | 잡 큐 / Node↔Python | Redis Streams (RabbitMQ 비채택)                                           | Accepted                  |
| [004](./ADR-004-audio-pitch-extraction.md)   | 오디오 피치 추출    | librosa pYIN (CREPE 교체 트리거 명시)                                     | Accepted                  |
| [005](./ADR-005-data-storage.md)             | 데이터 저장         | self-host Postgres+pgvector + Redis 2개 분리                              | Accepted                  |
| [006](./ADR-006-object-storage.md)           | 오브젝트 스토리지   | GCS + Signed URL + Lifecycle                                              | Accepted                  |
| [007](./ADR-007-authentication.md)           | 인증                | 직접 구현 + OAuth 2.1, 하이브리드 토큰 저장                               | Accepted                  |
| [008](./ADR-008-llm-embedding.md)            | LLM / 임베딩 (RAG)  | 로컬 Ollama: bge-m3 임베딩 + Gemma 4 생성 (OpenAI·Vertex는 설정으로 선택) | Accepted, 2026-12-29 개정 |
| [009](./ADR-009-observability.md)            | 관측성              | Prometheus + Grafana + Loki (self-host)                                   | Accepted                  |
| [010](./ADR-010-cicd-iac.md)                 | CI/CD · IaC         | Terraform + GitHub Actions + 단계적 CD(kubectl→ArgoCD)                    | Accepted                  |
| [011](./ADR-011-frontend.md)                 | 프론트엔드          | Next.js 정적 export → GCS 호스팅                                          | Accepted                  |

006, 010, 011의 GCS, Terraform, CD, GCS 호스팅은 배포할 때의 설계다. 지금 로컬에서 무엇으로 대신하는지는 [ADR-001 개정](./ADR-001-deployment-orchestration.md)의 표에 있다.

## 교체 트리거가 걸린 결정 (측정 후 재결정)

- **ADR-004**: pYIN → CREPE (재현성·합성 신호 정확도 무너지면)
- **ADR-008**: 로컬 모델 재선정 (맥이 꺼져 피드백이 자주 밀리거나, KB가 늘어 맞는 문서가 상위 4개에서 빠지면)
- **ADR-005**: self-host Postgres → Cloud SQL (운영 부담 커지면, dump→import)

## 단계적 진화가 걸린 결정 (1차 → 2차)

GKE에 다시 배포할 때만 해당한다. 지금은 로컬에서 실행한다(ADR-001 2026-12-29 개정).

- **ADR-001**: 단일 노드 풀 → Spot worker 풀 분리(taint/toleration)
- **ADR-010**: kubectl apply → ArgoCD GitOps
