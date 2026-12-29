# IMPLEMENTATION_KICKOFF — 구현 착수 가이드

> 착수 당시(2026-06)의 기록이다. 아래의 빈 칸은 남은 할 일이 아니다. 지금 상태와 다음 일은 [ROADMAP](ROADMAP.md)을 본다.

확정된 11개 ADR을 실제 코드로 옮기기 위한 **첫 단계**. 출발점은 `iflov/barebones` NestJS 스캐폴드.

## 0. barebones에서 이미 되는 것 (재사용)

전역 Validation/Exception/Response(표준 포맷 `{ code, message, data }`), Redis/Cache/BullMQ, Prometheus(`prom-client`), pino + **pino-loki**, Health Check, Swagger, Auth 시작점, Docker Compose, ESLint/Prettier/Husky/commitlint, Jest.

## 1. 가장 먼저 — DB 교체 (MariaDB → Postgres + pgvector)

barebones 기본 DB가 MariaDB이므로 ADR-005에 맞춰 교체:

- [ ] TypeORM 드라이버 `mariadb` → `pg`
- [ ] 로컬 `docker-compose.yml`의 db 이미지 → `pgvector/pgvector:pg16`
- [ ] `.env`의 DB 연결값 갱신, 마이그레이션에 `CREATE EXTENSION IF NOT EXISTS vector;`
- [ ] 엔티티에 vector 컬럼 타입 매핑 확인(kb_chunks.embedding)

## 2. Redis 분리 (1개 → 2개)

ADR-005: barebones의 단일 Redis를 둘로.

- [ ] `redis-queue`(Streams), `redis-session`(토큰·캐시) 연결을 별도 설정값으로 분리
- [ ] BULLMQ는 Node 내부 작업에만, 잡 큐는 **Redis Streams 직접 구현**(ADR-003)

## 3. 첫 수직 슬라이스 (end-to-end 1줄)

정확도·완성도보다 **흐름**이 먼저. 순서:

1. [ ] 인증 1차: 이메일/비밀번호 + argon2id + JWT access + refresh(redis-session 회전)
2. [ ] `POST /sessions/upload-url`: GCS 업로드용 Signed URL 발급(소유자=현재 사용자)
3. [ ] 클라이언트가 GCS에 직접 PUT → `POST /sessions`로 완료 알림 → `sessions` 생성 + `XADD analysis:jobs`
4. [ ] Python 워커 스텁: 스트림 consume → duration_s·voiced_ratio만 → `session_metrics` → `XACK`
5. [ ] `GET /sessions/:id`로 결과 확인

**검증**: 로그인 → 내 녹음 1개 업로드 → DB에 지표 행 → API로 조회.

## 4. 인프라 최소 (Terraform)

> 2026-12-29부터 하지 않는다. 지금은 로컬 Docker Compose로 실행한다([ADR-001 개정](adr/ADR-001-deployment-orchestration.md)). 실행 방법은 [README](../README.md#로컬-실행)에 있다.

- [ ] GKE Standard 단일 노드풀(e2-standard-2 ×1, autoscaler 1→2)
- [ ] GCS 버킷(오디오 / 백업 / FE), Artifact Registry, 필요한 IAM·Workload Identity
- [ ] (1차는 단일 풀, Spot worker 풀은 2차)

## 5. 모노레포 구조 (제안)

```
/apps/api          NestJS (barebones 확장)
/apps/worker-audio Python 오디오 워커
/apps/worker-rag   RAG 피드백 워커
/apps/web          Next.js 정적 export
/packages/shared   공통 타입/계약
/infra/terraform   IaC
/infra/k8s         매니페스트(1차 kubectl → 2차 ArgoCD)
/docs              ADR·SPEC·ARCHITECTURE
```

## 6. 에이전트로 진행하는 법

Claude Code / Codex에 `AGENTS.md`(정본) + 이 파일 + 해당 ADR을 컨텍스트로 주고, ROADMAP Week 1을 **단계별로** 요청. 한 번에 다 짜게 두지 말고 수직 슬라이스 단위로.

## 7. 주의 (가드레일 재확인)

- 응답 포맷 `{ code, message, data }` 항상 강제(interceptor/filter).
- Node↔Python은 Redis Streams 고정(ADR-003), 임의 변경 금지.
- RAG 피드백은 KB citation 필수, 유사도 임계값 미만 시 LLM 스킵.
- 시크릿 하드코딩 금지, `.env`/Secret만.
- "현상→데이터→근본원인": 추측 수정 금지, 측정 후 수정.
  EOF
  echo "kickoff 생성 완료"
