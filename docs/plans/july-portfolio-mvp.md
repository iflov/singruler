# 7월 포트폴리오 MVP 완성 계획

Status: IN PROGRESS

목표는 새 기능 과시가 아니라 `회원가입 → 업로드 → 분석 → 근거 피드백 → 공개 URL`을 한 번에 설명하고 재현할 수 있는 상태다. 현재 상태 근거는 [portfolio readiness](../verification/portfolio-readiness-2026-07-13.md)에 둔다.

## 유지할 기존 구현

- 인증, 사용자 소유권, Signed URL, Redis Streams 계약.
- pYIN 지표, 약점 규칙, 세션/추세 API.
- worker-rag 검색·유사도 gate·citation 검증.
- 기존 ADR의 GKE Standard, Postgres+pgvector, Redis 2개, GCS, 정적 Next.js 선택.

## 최소 수직 슬라이스

### Slice A — 브라우저 핵심 흐름

- 회원가입과 로그인.
- 파일 선택 → Signed URL PUT → 세션 confirm.
- 분석 상태 polling, 전체 지표와 약점 표시.
- feedback enqueue/polling, 본문과 citation 표시.
- web unit/component test, typecheck, static build.

### Slice B — RAG 실행 패키지

- worker-rag Dockerfile과 Compose 서비스.
- 저작권 문제가 없는 프로젝트 자체 demo KB.
- 로컬 fake-provider reindex/feedback 재현 절차.
- worker-rag pytest와 full-flow smoke.

### Slice C — 최소 배포 백본

- Kubernetes namespace, Postgres, redis-queue, redis-session, migration Job.
- API, worker-audio, worker-rag, metrics Service와 관측성 scrape 정합.
- 외부 API 진입점과 배포 순서.
- GitHub CI에서 API/web/Python 검증.

### Slice D — 공개 검증과 포트폴리오

- GCP project, image registry, Secret, domain/TLS를 주입해 rollout.
- 공개 URL에서 회원가입 → 업로드 → 분석 → feedback/citation smoke.
- health, queue drain, Prometheus target, 로그, backup/restore 확인.
- README, 실제 아키텍처, RAG 평가·지연·비용, 60~90초 데모 갱신.

## 컷 범위

- 세션 저널·자연어 Q&A.
- 추가 LLM/embedding 모델 비교.
- ArgoCD 전환을 위한 운영 과시.
- 비브라토 등 신규 오디오 지표.
- 분산 tracing.

## 완료 gate

1. root test/typecheck/lint/build와 API E2E.
2. worker-audio와 worker-rag pytest.
3. web test/typecheck/static build.
4. Compose config와 Kubernetes render, Terraform fmt/validate.
5. 공개 URL smoke와 60~90초 캡처.

5번은 GCP/GitHub credential, project/domain 값과 실제 비용 승인이 필요한 외부 gate다. 로컬 구현 완료와 공개 배포 완료를 같은 상태로 표시하지 않는다.
