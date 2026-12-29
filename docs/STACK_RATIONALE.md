# STACK_RATIONALE — 최종 스택 한눈에 보기

> ⚠️ 이 문서는 **요약**이다. 각 결정의 상세 근거·대안·트레이드오프는 [ADR](./adr/README.md)이 정본이다.
> (초기 버전에는 e2-micro·단일 VM Compose 등 옛 가정이 있었으나, 멀티유저 공개 서비스 + GKE로 전환되며 폐기됨.)

> **2026-12-29 변경**: 지금은 로컬 Docker Compose로 실행한다([ADR-001 개정](./adr/ADR-001-deployment-orchestration.md)). 표에 "배포 설계"라고 적은 줄은 GKE에 다시 배포할 때만 해당한다.

## 전체를 관통하는 두 기준

- **적정 규모(right-sizing)**: 도메인이 정당화 못 하는 기술은 안 넣는다. → RabbitMQ·트레이싱·Kafka/ES 보류.
- **단계적 진화(phased)**: 1차 단순 → 2차 고도화. → 노드 풀, CD(배포 설계).
- 제약: **비용·운영 학습 우선**, 공개 환경을 운영할 때 상한 ~₩100,000/월. 지금은 로컬 실행이라 클라우드 비용이 없다.

## 스택 요약

| 영역              | 선택                                    | 한 줄 이유                                                | ADR |
| ----------------- | --------------------------------------- | --------------------------------------------------------- | --- |
| 실행 환경         | 로컬 Docker Compose                     | 클라우드 비용 없음, 로컬 Ollama 모델에 바로 닿음          | 001 |
| 배포 설계         | GKE Standard + (2차)Spot worker 풀      | 매니지드 K8s 운영 경험, 2026-07-13 공개 검증 뒤 미운영    | 001 |
| API               | NestJS                                  | 표준 포맷·가드 한 곳 강제, 주력 스택                      | 002 |
| 잡 큐             | Redis Streams                           | 언어 중립(Node↔Python), 추가 인프라 0                     | 003 |
| 피치 추출         | librosa pYIN                            | 가벼움·빠른 기동, 추세 분석엔 충분                        | 004 |
| DB                | self-host Postgres 16 + pgvector        | 비용·학습, 관계형+벡터 한 DB                              | 005 |
| Redis             | 2개 분리(queue / session+cache)         | 장애·부하 격리                                            | 005 |
| 오브젝트 스토리지 | GCS + Signed URL (로컬 fake-gcs-server) | DB·PVC 회피, API 부하 경감                                | 006 |
| 인증              | 직접 구현 + OAuth 2.1, 하이브리드 토큰  | 밑바닥 이해 증명, Redis(검증)+Postgres(감사)              | 007 |
| 임베딩            | bge-m3 (로컬 Ollama, 1024차원)          | 외부 키·호출 비용 없음, 비교 시험에서 맞는 문서 1위 23/24 | 008 |
| 생성              | Gemma 4 26B-A4B (로컬 Ollama)           | 외부 키·호출 비용 없음, 비교 시험에서 인용 13/13          | 008 |
| 관측성            | Prometheus + Grafana + Loki             | 직접 운영, barebones에 이미 구성                          | 009 |
| IaC               | Terraform (배포 설계)                   | 인프라 코드화·재현                                        | 010 |
| CI                | GitHub Actions                          | lint→test→이미지 빌드, 푸시·배포 단계 없음                | 010 |
| CD                | (1차)kubectl → (2차)ArgoCD (배포 설계)  | GitOps로 진화                                             | 010 |
| 프론트            | Next.js 정적 export (로컬 `yarn dev`)   | 풀스택 키워드, 프론트 서버 운영 없음                      | 011 |

## 의도적으로 "안 쓴" 것 (적정 규모의 증거)

- **RabbitMQ/Kafka**: 단일 종류 잡엔 과함 → Redis Streams로 충분.
- **ElasticSearch**: 단일 사용자~소규모엔 불필요 → pgvector + pg_trgm 하이브리드.
- **전용 벡터 DB(Pinecone 등)**: 수천만 벡터 이하엔 pgvector 충분.
- **분산 트레이싱**: MVP엔 과함 → OTel 여지만.
- **SSR(Next)**: 대시보드엔 이점 없고 클러스터 메모리만 소모 → 정적 export.

## 면접용 한 문장

> "요금·운영 학습을 우선하되 멀티유저 공개 서비스라는 요구에 맞춰, GKE 위에 적정 규모로 설계하고 공개 환경에서 검증했다. 지금은 비용 때문에 로컬 Compose로 실행한다. 각 결정은 '도메인이 정당화하는가'와 '단계적으로 진화할 수 있는가'를 기준으로 골랐고, 안 쓴 기술(RabbitMQ·ES·트레이싱)에도 같은 논리가 적용된다."
