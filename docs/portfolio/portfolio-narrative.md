# SingRuler 포트폴리오 내러티브

## 문제

코인노래방 녹음은 원곡 멜로디와 저작권 음원을 서비스가 보유하지 않는다. 그래서 절대 점수 대신 같은 사용자의 피치 안정성, 음역, 지속시간과 변화 추세를 본다. 피드백도 LLM의 일반론이 아니라 프로젝트가 소유한 발성 KB 근거가 있을 때만 제공해야 한다.

## 해법

핵심은 `업로드 → 지표 → 약점 → citation 피드백` 한 줄이다.

- Signed URL로 브라우저가 오디오를 GCS에 직접 업로드한다.
- NestJS API는 인증·소유권·세션 상태와 Redis Streams 작업 제출을 담당한다.
- Python `worker-audio`는 pYIN 지표와 `weakness_flags`를 저장한다.
- `worker-rag`는 vector + `pg_trgm` 후보를 RRF로 합치고, 최고 cosine이 기준(bge-m3 `0.53`) 이상일 때만 생성한다.
- 생성 citation은 검색된 chunk id와 교집합일 때만 저장한다. 근거가 약하거나 citation이 무효면 `no_evidence`다.
- 웹은 회원가입, 업로드, polling, 전체 지표·약점, feedback/citation, 세션 추세를 한 흐름으로 보여준다.

## 면접에서 설명할 핵심 결정

### Redis Streams를 Node↔Python 경계로 둔 이유

한 종류의 비동기 작업군에 RabbitMQ를 추가하는 대신 이미 운영하는 Redis에 consumer group을 사용했다. 장점은 인프라 수가 적고 stream을 직접 관찰하기 쉽다는 점이다. 대가는 pending reclaim, 멱등성, retry와 DLQ를 애플리케이션이 책임져야 한다는 점이다. 두 worker 모두 신규 group이 기존 backlog를 읽고 실패 작업을 DLQ로 보내도록 테스트했다.

### Signed URL을 선택한 이유

API가 음원 바이트를 프록시하지 않아 메모리·대역폭과 timeout을 줄인다. 대신 사용자 소유 object key, 짧은 만료, content type, bucket CORS를 계약으로 잠가야 한다. API E2E는 Signed PUT과 confirm 후 queue 적재까지 검증한다.

### self-host Postgres + pgvector를 선택한 이유

세션·지표·KB·citation 감사 데이터를 한 트랜잭션 DB에 두고 `pg_trgm`과 vector 검색을 함께 설명할 수 있다. Elasticsearch나 별도 vector DB를 운영하지 않는 대신 PVC, backup/restore와 stateful upgrade 부담이 생긴다. 실제 gzip SQL을 임시 DB로 복원해 12개 public table과 핵심 row count를 확인했다. 실제 트래픽과 운영시간이 커지면 Cloud SQL이 교체 후보이다.

### pYIN과 교체 trigger

pYIN은 CPU에서 동작하고 합성 사인파·글리산도로 정확도와 회귀를 고정하기 쉽다. 반주·노이즈·다성 환경에서 재현성이 기준 아래로 떨어지면 CREPE 계열을 비교한다. 모델을 먼저 추가하지 않고 현재 입력에서 측정된 실패를 교체 근거로 삼는다.

### RAG가 답을 거절하는 이유

포트폴리오 데모의 답변률보다 근거 정합을 우선한다. similarity gate 아래에서는 생성 비용을 쓰지 않고, 모델이 인용한 id 중 검색 결과에 없는 것은 뺀다. 맞는 인용이 하나도 남지 않으면 grounded 결과로 저장하지 않는다. KB가 작은 초기에는 `no_evidence`가 늘지만, 실패가 사용자에게 보이고 평가 가능하다.

2026-07-13 공개 E2E는 이 검색·gate·citation 흐름을 deterministic fake provider로 검증했다. 당시 DB의 모델 필드가 `gemini-2.5-flash`여도 실제 Gemini 호출로 설명하지 않는다. 2026-12-29부터 임베딩은 bge-m3, 생성은 Gemma 4 26B로 로컬 Ollama에서 돌린다. 근거가 있는 입력 13건은 모두 맞는 문서를 인용했고, 근거가 없는 5건은 인용하지 않았다. 검색 결과가 약점과 관련 있는지는 코드가 아니라 모델이 판단한다는 한계가 있다([ADR-008](../adr/ADR-008-llm-embedding.md)).

### GKE Standard와 정적 웹의 트레이드오프

GKE Standard와 self-host stateful 서비스는 개인 MVP에는 운영 부담이 크다. 선택 이유는 Node API, 두 Python worker, Redis Streams, Postgres, 관측성의 실제 배포 경계를 학습·설명하기 위해서다. 2026-07-13에 실제 `asia-northeast3-a` GKE에 이 서비스들을 배포해 검증했고(지금은 운영하지 않는다), Next.js는 정적 export + GCS + global HTTPS load balancer로 두어 프론트 Pod와 SSR 운영을 제거했다. 클러스터·ArgoCD·모델 기능을 더 늘리는 대신 핵심 수직 흐름을 먼저 완성했다.

## 검증된 결과

아래는 2026-07-13 기준이며, 공개 환경 결과는 당시의 기록이다.

- NestJS unit 231개와 API E2E 13개.
- pYIN/약점 worker-audio 37개.
- worker-rag 29개, demo KB 4개 reindex, 실제 Compose queue→worker→Postgres grounded citation smoke.
- web 19개와 lint/typecheck/static build.
- Compose config, Kubernetes render, Terraform fmt/validate.
- RAG offline orchestration 1,000회 p50 `0.114ms`, p95 `0.126ms`; 외부 provider와 DB/network는 제외.
- 공개 web/API HTTPS 200과 두 Google-managed certificate `Active`.
- API, Postgres, Redis 2개, worker 2개, Prometheus/Grafana/Loki/kube-state-metrics Running; migration Completed; Pending/Failed pod 0.
- 공개 13초 수직 E2E: register 201 → login 200 → GCS PUT 200 → confirm 200 → analyzed → feedback 202 → `range-expansion.md` grounded citation.
- 두 Redis Streams consumer group pending 0 / lag 0.
- Terraform `11 add / 0 change / 0 destroy` 적용, GKE/Artifact Registry/GSA/Workload Identity/GCS/load balancer 실제 생성.
- backup CronJob이 9,489-byte gzip SQL을 생성하고 임시 DB restore drill에서 public tables 12개와 users 4, sessions 4, feedback 2, kb_documents 4를 확인한 뒤 임시 DB 삭제.

수치와 한계는 [RAG 평가 기록](../verification/rag-evaluation-latency-cost.md)에 있다.

## 남은 위험과 정직한 설명

- 공개 환경은 운영하지 않는다. 2026-07-13에 검증한 웹과 API 주소는 지금 접속되지 않는다.
- 로컬 모델 평가는 생성 18건, 검색 24건, KB 문서 4개로 작다. 응답 시간 p50/p95는 측정하지 않았다.
- OpenAI/Vertex 실제 호출은 검증하지 않았다. 2026-07-13 공개 E2E는 deterministic fake provider였고 실제 모델 비용은 `$0`이다.
- Google OAuth callback은 공개 환경에서 아직 검증하지 않았다.
- 공개 환경에서 Loki pod를 띄웠지만 GKE stdout collection path는 검증하지 않았다.
- worker-rag 전용 Prometheus duration/failure counter가 남았다.
- 최종 60~90초 영상/GIF 캡처가 남았다.

백업 권한은 첫 실행에서 `objectCreator`만으로 `gsutil`의 대상 list가 403을 반환해 실패했다. 현재 CronJob workflow에는 backup GSA의 `objectCreator + objectViewer` 조합이 필요하다는 운영 교훈을 얻었고, 권한 보완 후 생성과 복원을 모두 검증했다.

면접에서 사용할 정확한 문장은 “2026년 7월 공개 GKE 환경에서 회원가입부터 GCS 업로드, Python 분석 worker, Redis Streams, Postgres, grounded citation까지 수직 흐름을 fake provider로 검증했다. 지금은 공개 환경을 내리고 로컬에서 실행하며, RAG는 로컬 bge-m3와 Gemma 4로 실제 피드백을 생성한다. 평가 입력이 적어 품질 수치는 초기 결과로만 말한다”이다.
