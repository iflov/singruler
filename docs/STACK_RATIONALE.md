# STACK_RATIONALE — 최종 스택 한눈에 보기

> ⚠️ 이 문서는 **요약**이다. 각 결정의 상세 근거·대안·트레이드오프는 [ADR](./adr/README.md)이 정본이다.
> (초기 버전에는 e2-micro·단일 VM Compose 등 옛 가정이 있었으나, 멀티유저 공개 서비스 + GKE로 전환되며 폐기됨.)

## 전체를 관통하는 두 기준

- **적정 규모(right-sizing)**: 도메인이 정당화 못 하는 기술은 안 넣는다. → RabbitMQ·트레이싱·Kafka/ES 보류.
- **단계적 진화(phased)**: 1차 단순 → 2차 고도화. → 노드 풀, CD.
- 제약: **비용·운영 학습 우선**, 상한 ~₩100,000/월. AWS 무료 소진 → **GCP**.

## 스택 요약

| 영역              | 선택                                   | 한 줄 이유                                                | ADR |
| ----------------- | -------------------------------------- | --------------------------------------------------------- | --- |
| 오케스트레이션    | GKE Standard                           | 회사들이 쓰는 매니지드 K8s 운영 경험, 컨트롤플레인 무료   | 001 |
| 노드              | e2-standard-2 + (2차)Spot worker 풀    | 버스트 워커는 Spot으로 비용 방어                          | 001 |
| 로컬 dev          | kind                                   | dev/prod parity(prod=정통 K8s)                            | 001 |
| API               | NestJS                                 | 표준 포맷·가드 한 곳 강제, 주력 스택                      | 002 |
| 잡 큐             | Redis Streams                          | 언어 중립(Node↔Python), 추가 인프라 0                     | 003 |
| 피치 추출         | librosa pYIN                           | 가벼움·빠른 기동, 추세 분석엔 충분                        | 004 |
| DB                | self-host Postgres 16 + pgvector       | 비용·학습, 관계형+벡터 한 DB                              | 005 |
| Redis             | 2개 분리(queue / session+cache)        | 장애·부하 격리                                            | 005 |
| 오브젝트 스토리지 | GCS + Signed URL + Lifecycle           | DB·PVC 회피, API 부하 경감                                | 006 |
| 인증              | 직접 구현 + OAuth 2.1, 하이브리드 토큰 | 밑바닥 이해 증명, Redis(검증)+Postgres(감사)              | 007 |
| 임베딩            | bge-m3 (로컬 Ollama, 1024차원)         | 외부 키·호출 비용 없음, 비교 시험에서 맞는 문서 1위 23/24 | 008 |
| 생성              | Gemma 4 26B-A4B (로컬 Ollama)          | 외부 키·호출 비용 없음, 비교 시험에서 인용 13/13          | 008 |
| 관측성            | Prometheus + Grafana + Loki            | 직접 운영, barebones에 이미 구성                          | 009 |
| IaC               | Terraform                              | 인프라 코드화·재현                                        | 010 |
| CI                | GitHub Actions                         | lint→test→빌드→Artifact Registry                          | 010 |
| CD                | (1차)kubectl → (2차)ArgoCD             | GitOps로 진화                                             | 010 |
| 프론트            | Next.js 정적 export → GCS              | 풀스택 키워드 + 클러스터 메모리 0 부담                    | 011 |

## 의도적으로 "안 쓴" 것 (적정 규모의 증거)

- **RabbitMQ/Kafka**: 단일 종류 잡엔 과함 → Redis Streams로 충분.
- **ElasticSearch**: 단일 사용자~소규모엔 불필요 → pgvector + pg_trgm 하이브리드.
- **전용 벡터 DB(Pinecone 등)**: 수천만 벡터 이하엔 pgvector 충분.
- **분산 트레이싱**: MVP엔 과함 → OTel 여지만.
- **SSR(Next)**: 대시보드엔 이점 없고 클러스터 메모리만 소모 → 정적 export.

## 면접용 한 문장

> "요금·운영 학습을 우선하되 멀티유저 공개 서비스라는 요구에 맞춰, GKE 위에 적정 규모로 설계했다. 각 결정은 '도메인이 정당화하는가'와 '단계적으로 진화할 수 있는가'를 기준으로 골랐고, 안 쓴 기술(RabbitMQ·ES·트레이싱)에도 같은 논리가 적용된다."
