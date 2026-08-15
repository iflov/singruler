# 포트폴리오 공개 준비 상태 — 2026-07-13

이 문서는 작업 시작 시점의 감사 분류와 이번 패스에서 채운 항목을 함께 보존한다. 과거 계획 문서의 체크박스보다 현재 코드와 실행 결과를 우선한다.

## 이미 구현되고 검증된 부분

- 이메일 회원가입·로그인, argon2id 비밀번호 해시, JWT access token, Redis refresh token 회전과 재사용 탐지.
- GCS Signed URL 발급, 브라우저 직접 PUT, 업로드 확인 후 `analysis:jobs` 적재.
- `worker-audio`의 Redis Streams consumer group, pending reclaim, DLQ, pYIN 지표와 `weakness_flags` 저장.
- 사용자 소유권이 적용된 세션 목록·상세·추세 API.
- `feedback:jobs`, `worker-rag` 하이브리드 검색, 유사도 임계값, citation 교집합 검증, `no_evidence` 저장.
- API 전역 응답 envelope, 예외 필터, Pino 로그, health/metrics endpoint.
- 2026-07-13 fresh 검증:
  - NestJS unit: 36 suites, 231 tests 통과.
  - API/Postgres/Redis/fake-GCS E2E: 13 tests 통과.
  - `apps/web`: 19 tests, lint, typecheck, static export build 통과.
  - `worker-audio`: 37 tests 통과.
  - `worker-rag`: 29 tests 통과, 실제 Postgres가 필요한 4 tests는 환경 조건에 따라 skip.
  - 최신 Compose 이미지로 API, `worker-audio`, `worker-rag` 재기동 후 `/v1/system/health`의 database, Redis, storage, heap check가 모두 `up`.
  - 로컬 브라우저에서 신규 회원가입 → 세션 화면 진입을 확인하고, 같은 계정으로 Signed URL 업로드 → `analysis:jobs` → pYIN 분석 → `feedback:jobs` → grounded feedback/citation까지 실행했다. 최종 화면에 `narrow_range`, `range-expansion.md` 출처가 렌더링됐고 브라우저 console error는 0건이었다.
  - 근거가 없는 세션은 같은 수직 흐름에서 `no_evidence`와 빈 citation으로 종료되어 LLM 결과를 근거 있는 것처럼 표시하지 않았다.
  - 이전 로컬 테스트의 누락 객체 작업은 4번째 delivery에서 `analysis:dlq`로 이동했고, 최종 `analysis:jobs/audio-workers`, `feedback:jobs/rag-workers` pending은 각각 0이었다.
  - 공개 웹 `https://singruler.8-233-110-30.sslip.io`는 HTTPS 200(`0.115s`), API health는 HTTPS 200(`0.050s`)으로 응답했고 database, memory, storage, Redis 상태가 모두 `up`이었다.
  - `asia-northeast3-a` GKE에서 API, Postgres, redis-queue, redis-session, worker-audio, worker-rag가 `Running`, migration이 `Completed` 상태였고 Pending/Failed pod는 0개였다.
  - Prometheus, Grafana, Loki, kube-state-metrics pod가 `Running`이며, web/API ManagedCertificate가 모두 `Active`였다.
  - 공개 수직 E2E는 13초 안에 register 201 → login 200 → GCS PUT 200 → confirm 200 → analyzed → feedback enqueue 202 → `range-expansion.md` grounded citation 저장까지 완료했다. 두 stream consumer group은 최종 pending 0 / lag 0이었다.
  - 위 공개 RAG E2E는 deterministic fake provider를 사용했다. 저장된 모델 필드가 `gemini-2.5-flash`여도 실제 Gemini 호출 증거로 해석하지 않는다.
  - backup CronJob 첫 실행은 backup GSA에 `objectCreator`만 있어 `gsutil` 대상 list가 403으로 실패했다. `objectViewer`를 추가한 뒤 `backups/20260713121305.sql.gz`(9,489 bytes)를 생성했고, 임시 DB에 복원해 public tables 12개, users 4개, sessions 4개, feedback 2개, kb_documents 4개를 확인한 뒤 임시 DB를 삭제했다.

## 구현됐지만 실제 동작 또는 배포 검증이 필요한 부분

- Google OAuth는 fake provider 계약 테스트만 통과했으며 실제 Google callback은 미검증이다.
- OpenAI embedding과 Vertex Gemini 코드는 구현됐지만 안전한 key 주입 승인과 live 호출 기록이 없다. 현재 공개 E2E는 deterministic fake provider 기반이다.
- GKE workload, GCS, load balancer, GSA/Workload Identity와 기본 관측성 pod는 실제 배포됐다. Loki의 GKE stdout 수집 경로는 아직 검증이 필요하다.
- 실제 KB 기반 Recall@4, no-evidence 오분류율, provider 포함 p50/p95 지연은 운영 credential로 다시 측정해야 한다.
- 60~90초 데모 미디어는 아직 캡처하지 않았다.

## 시작 시점에 반드시 추가하거나 확인해야 했던 부분

- 회원가입 → 업로드 → 분석 → 약점 → RAG 피드백/citation을 한 화면 흐름으로 제공하는 웹 UI. **이번 패스 구현·test/build 완료.**
- `worker-rag` 컨테이너, 로컬 Compose 서비스, Kubernetes Deployment, 데모용 자체 KB. **이번 패스 구현·Compose grounded smoke 완료.**
- Kubernetes의 Postgres, redis-queue, redis-session, migration Job과 외부 API 진입점. **실제 배포 완료.**
- 이미지 태그, Secret, GCP project/domain 값이 채워진 실제 배포와 공개 URL. **완료.**
- 공개 환경 smoke/E2E, queue drain, backup/restore drill. **완료.** 로그 수집 경로는 대기.
- 60~90초 데모 캡처와 README URL/미디어 갱신.

## 이번 패스 후 남은 공개 gate

- 공개 Google OAuth callback 검증.
- OpenAI/Vertex key의 안전한 주입 승인과 live provider RAG 품질·token usage·p50/p95 측정.
- Loki stdout collection path 검증.
- 최종 60~90초 영상/GIF 캡처.

## 실제 배포 증거 요약

| 항목      | 결과                                                                     |
| --------- | ------------------------------------------------------------------------ |
| 공개 웹   | `https://singruler.8-233-110-30.sslip.io`, HTTPS 200, total `0.115s`     |
| 공개 API  | `https://api.34-128-139-202.sslip.io`, health HTTPS 200, total `0.050s`  |
| Terraform | `11 add / 0 change / 0 destroy` 적용                                     |
| TLS       | web/API Google-managed certificate `Active`                              |
| GCP 기반  | GKE, Artifact Registry, GSA/Workload Identity, GCS buckets, LB 생성 완료 |
| GKE       | 핵심 서비스와 관측성 pod Running, migration Completed, Pending/Failed 0  |
| 공개 E2E  | 13초, 회원가입부터 grounded citation까지 완료                            |
| 백업/복원 | gzip SQL 9,489 bytes 생성, 임시 DB 복원과 핵심 row count 검증 완료       |
| 외부 모델 | 미호출; deterministic fake provider, 실제 모델 비용 `$0`                 |

## 범위 결정

7월 포트폴리오 MVP에는 자연어 저널 Q&A, 정밀 비브라토 분석, ArgoCD 전환, 추가 모델 비교를 넣지 않는다. 공개 데모를 막는 인증·업로드·분석·RAG·배포·관측성 정합만 우선한다.
