# Plan — Week4 Slice: 운영 하드닝 (Rate Limit · GCS Lifecycle · 백업 CronJob · 2차 고도화)

> Status: **DRAFT (pending approval)** — 구현 전 승인 필요. 소스 미변경.
> Scope: ROADMAP Week 4 중 "rate limit, 오디오 Lifecycle 자동 삭제, pg_dump→GCS 백업 CronJob" (필수) + "Spot worker 풀 분리 / ArgoCD GitOps 전환" (2차 고도화, 우선순위 포함).
> 선행: Week1 슬라이스(인증·업로드·Redis Streams 적재), Week2 슬라이스(pYIN 지표), **`infra-terraform-gke-slice.md`(`infra/terraform`·`infra/k8s` 베이스 소유자)**.
>
> ⚠️ **오케스트레이터 정합 노트 (교차 계약 C-1 — `docs/plans/README.md` 우선)**: 본 문서 초안은 infra 슬라이스가 없던 가정으로 "`infra/terraform`·`infra/k8s` 최초 생성"이라 적었으나, **베이스 생성 소유권은 `infra-terraform-gke-slice.md`에 있다.** 이 슬라이스는 그 베이스를 **확장만** 한다: ① GCS 버킷을 새로 만들지 말고 infra가 만든 `google_storage_bucket`에 `lifecycle_rule`만 추가, ② GKE 클러스터/default 노드풀 재생성 금지 — **Spot 노드풀만 추가**, ③ backup CronJob·worker Spot Deployment는 infra의 `infra/k8s/` 구조 안에 배치. 아래 §B/§D의 `providers.tf`/`variables.tf` "최초 생성" 표현은 infra 미선행 시 폴백으로만 해석한다.

## 목표 한 줄

`redis-session` 기반 엔드포인트별 rate limit, GCS Lifecycle 자동 삭제, pg_dump→GCS 백업 CronJob을 배포하여 멀티유저 공개 서비스의 운영 가드레일을 닫는다. 2차 고도화로 Spot worker 풀 분리(taint/toleration) + XAUTOCLAIM 멱등성 보강을 우선 구현하고, ArgoCD GitOps 전환을 선택 항목으로 추가한다.

## RALPLAN-DR Summary

### Principles

1. **운영 현실 직면**: rate limit·스토리지 비용·데이터 복구는 공개 멀티유저 서비스에서 선택이 아닌 필수. 이 슬라이스가 없으면 포트폴리오 "실 운영" 주장이 공허해진다.
2. **복구 검증까지가 백업**: pg_dump만 존재하고 restore 절차가 없으면 무의미. 복구 리허설을 Acceptance Criteria에 포함해야 백업이 완성된다.
3. **기존 인프라 최대 재활용**: `ThrottlerModule`·`ThrottlerGuard`는 이미 `app.module.ts`에 등록됨(docker-compose `THROTTLE_TTL/LIMIT` 확인). `redis-session` 연결도 존재(`buildSessionRedisOptions`). 외부 패키지 추가보다 기존 의존성 활용 우선.
4. **Lifecycle 삭제 기간 = 분석 완료 소요 × 충분한 배수**: 업로드 직후 큐잉 → 분석은 수분~수시간 내 완료. 30일 기간이면 분석 중 삭제 위험은 사실상 없음. 단, `session.status='failed'`·`processing` 잔재 파일도 30일 내 정리되는 트레이드오프를 문서화.
5. **Spot 중단 = XAUTOCLAIM 없이 도입 불가**: XAUTOCLAIM 없으면 Spot 선점 시 ack 안 된 잡이 영구 pending → 세션 분석 중단. Spot 풀 도입과 XAUTOCLAIM 완성은 반드시 같이 진행.

### Decision Drivers (top 3)

1. **Rate limit 저장소 정확성**: 현재 `ThrottlerModule`은 in-memory(기본값) → 다중 replica 환경에서 limit이 replica 수만큼 배수로 느슨해짐. `redis-session` 기반으로 전환해야 분산 정확도 확보.
2. **Spot 풀 vs ArgoCD 우선순위**: Spot 풀은 비용 방어(ADR-001)이자 XAUTOCLAIM Week1 잔여(ADR-003 미완성)를 닫는 필수 연결고리 → 우선 #1. ArgoCD는 운영 성숙도 개선이지만 Spot 풀 없이도 서비스 기능 유지 → 선택 #2.
3. **Terraform 최초 도입**: `infra/terraform/`이 미존재. 이 슬라이스에서 GCS Lifecycle 리소스를 시작으로 IaC 도입(ADR-010 정합). Spot 노드 풀도 Terraform으로 선언.

### Viable Options

**O-ratelimit A — redis-session 기반 커스텀 ThrottlerStorage (채택)**

- `ThrottlerStorage` 인터페이스 구현체를 직접 작성, `SESSION_REDIS_CLIENT`(ioredis)를 주입.
- pros: 기존 연결 재사용(새 Redis 연결 불필요), 키 네임스페이스 직접 제어, 외부 패키지 0.
- cons: ThrottlerStorage 보일러플레이트 ~50줄.

**O-ratelimit B — `@nestjs-throttler-storage-redis` 패키지 (비채택)**

- 커뮤니티 패키지 직접 사용.
- cons: 추가 의존성 + ioredis 연결 새로 생성(redis-session과 중복), 키 네임스페이스 제어 어려움.

**O-lifecycle A — Terraform `google_storage_bucket` lifecycle 블록 (채택)**

- `infra/terraform/gcs.tf`에 lifecycle 조건 선언. ADR-010 IaC 정합. 이 슬라이스에서 Terraform 최초 도입.

**O-lifecycle B — `gsutil lifecycle set` 스크립트 (폴백)**

- Terraform 환경 구축이 이 슬라이스 범위를 초과할 경우 `scripts/setup-gcs-lifecycle.sh`로 대체.
- 동일한 검증 경로 유지.

**O-backup A — k8s CronJob + pg_dump + GCS 업로드 (채택)**

- `infra/k8s/backup/pg-backup-cronjob.yaml`. pg_dump → gzip → GCS 버킷.
- CronJob 실패 시 Alertmanager(ADR-009) 알림 연계.

**O-spot A — Spot worker 풀 분리 + XAUTOCLAIM 완성 (채택, 2차 우선 #1)**

- Terraform으로 Spot 노드 풀(`workload=audio-worker:NoSchedule` taint).
- worker-audio Deployment에 toleration + nodeAffinity.
- `__main__.py`에 XAUTOCLAIM reclaim 루프 + DLQ 추가.
- pros: 비용 방어(ADR-001 정합), ADR-003 Spot 내성 완성. cons: Spot 선점 시 수초~수분 재기동 지연.

**O-argocd A — ArgoCD GitOps 전환 (선택, 2차 #2)**

- `infra/argocd/` Application 매니페스트. GitHub Actions는 이미지 빌드·푸시·매니페스트 태그 업데이트까지. ArgoCD가 클러스터 반영(pull 모델).
- pros: ADR-010 2차 계획 실행, 드리프트 감지·롤백 UI. cons: 상시 컴포넌트 추가(메모리 ~256MB), 시크릿 관리 복잡도.

**선택: ratelimit A + lifecycle A(폴백 B) + backup A + spot A + argocd A(선택).**

---

## 현재 코드 상태 (검증된 사실)

| 항목               | 현황                                                                               |
| ------------------ | ---------------------------------------------------------------------------------- |
| ThrottlerModule    | `app.module.ts`에 등록, ThrottlerGuard APP_GUARD. **저장소 = in-memory(기본값)**.  |
| SESSION_REDIS      | `buildSessionRedisOptions`(`redis.config.ts`), `SESSION_REDIS_KEY_PREFIX='sess:'`. |
| GcsStorageProvider | 객체 키 `users/{userId}/sessions/{sessionId}/recording{ext}`. Lifecycle 설정 없음. |
| infra/terraform/   | **미존재**. `infra/fake-gcs/`만 있음.                                              |
| infra/k8s/         | **미존재**. k8s 매니페스트 없음.                                                   |
| XAUTOCLAIM         | `__main__.py`: `xreadgroup`/`xack`만. **pending reclaim·DLQ 없음** (Week1 잔여).   |
| GCS 백업 CronJob   | **미존재**.                                                                        |
| Spot 노드 풀       | **미존재**. Terraform/GKE 미작성.                                                  |
| ArgoCD             | **미존재**. CD는 kubectl apply(1차) 상태.                                          |

---

## 변경/추가 파일 (경로 정본)

### A. Rate Limit — redis-session 기반 분산 카운팅

1. **신규 `src/infra/throttle/throttle-redis.storage.ts`**
   `ThrottlerStorage` 인터페이스 구현체. `SESSION_REDIS_CLIENT`(ioredis) 주입.
   - `increment(key, ttl)`: `INCR throttle:{name}:{identifier}` → 1이면 `EXPIRE ttl` 설정.
   - 키 포맷: `throttle:{throttlerName}:{identifier}` (ioredis `keyPrefix: 'sess:'`가 자동 접두 → 실제 `sess:throttle:{name}:{identifier}`).
   - 인증 엔드포인트는 `identifier = userId`, 공개 엔드포인트는 `identifier = IP`.

2. **신규 `src/infra/throttle/throttle.module.ts`**
   `ThrottleRedisStorage`를 provide. `RedisModule` import.

3. **수정 `src/app.module.ts`**
   `ThrottlerModule.forRootAsync`에 `storage: ThrottleRedisStorage` 주입 + 엔드포인트별 복수 throttler:
   - `default`: TTL 60s, limit 100 (일반 API).
   - `upload`: TTL 60s, limit 10 (Signed URL 발급 — 비용 높은 연산, 인증 필수).

4. **수정 `src/sessions/sessions.controller.ts`**
   `POST /upload-url`에 `@Throttle({ upload: { ttl: 60_000, limit: 10 } })` 데코레이터 추가.

5. **수정 `src/config/env.validation.ts`**
   `THROTTLE_LIMIT_UPLOAD`(기본 10), `THROTTLE_TTL_UPLOAD`(기본 60000) 환경변수 검증 추가.

6. **신규 `src/infra/throttle/throttle-redis.storage.spec.ts`**
   `increment` 후 TTL 존재 확인, TTL 소진 후 카운트 리셋, 다른 key 간 독립성, 동일 key 동시 증가 단언.

### B. GCS Lifecycle — 오디오 자동 삭제

7. **신규 `infra/terraform/providers.tf`**
   `google` provider 설정 (`project`, `region` 변수 사용).

8. **신규 `infra/terraform/variables.tf`**
   `project_id`, `bucket_name`, `backup_bucket_name`, `region` 변수 선언.

9. **신규 `infra/terraform/gcs.tf`**
   `google_storage_bucket` 리소스 (기존 버킷은 `terraform import` 경로 명시):

   ```hcl
   lifecycle_rule {
     condition { age = 7 }
     action    { type = "SetStorageClass"; storage_class = "NEARLINE" }
   }
   lifecycle_rule {
     condition { age = 30 }
     action    { type = "Delete" }
   }
   ```

   - 7일 후 NEARLINE(비용 절감), 30일 후 삭제.
   - 분석은 업로드 직후 큐잉 → 수분~수시간 내 완료. 30일 여유는 충분.
   - 백업 버킷도 같은 파일에 선언(보존 90일).

10. **폴백 `scripts/setup-gcs-lifecycle.sh`** (Terraform 대신 사용 시)
    `gsutil lifecycle set` 명령 + lifecycle JSON 포함. Terraform 환경 미비 시 동일 효과 제공.

### C. pg_dump → GCS 백업 CronJob

11. **신규 `infra/k8s/backup/pg-backup-cronjob.yaml`**
    - Schedule: `0 18 * * *` (매일 새벽 3시 KST = UTC 18:00).
    - Image: `postgres:16-alpine` 기반 커스텀 이미지 or `google/cloud-sdk:alpine` (pg_dump + gsutil).
    - `successfulJobsHistoryLimit: 3`, `failedJobsHistoryLimit: 5`.
    - 환경변수: k8s Secret에서 `PGPASSWORD`, `GCS_BACKUP_BUCKET`.
    - 명령: `pg_dump -h $DB_HOST -U $DB_USER $DB_NAME | gzip | gsutil cp - gs://$GCS_BACKUP_BUCKET/backups/$(date +%Y%m%d%H%M%S).sql.gz`
    - GCS 인증: Workload Identity(GKE) 또는 Service Account JSON Secret.

12. **신규 `infra/k8s/backup/pg-backup-secret.yaml`** (템플릿 — 실 값 하드코딩 금지)
    `DB_HOST`, `PGPASSWORD`, `GCS_BACKUP_BUCKET` Secret 템플릿. 실 값은 배포 시 주입.

13. **신규 `scripts/pg-restore-test.sh`**
    복구 리허설 스크립트:
    1. `gsutil ls gs://{backup-bucket}/backups/` → 최신 `.sql.gz` 다운로드.
    2. `gunzip | psql -h {test-host}` → 로컬/테스트 Postgres에 restore.
    3. `SELECT count(*) FROM sessions`, `SELECT count(*) FROM users` → 원본 행 수 비교.
    4. 불일치 시 비제로 exit(CI 또는 수동 검증 실패 명시).

14. **수정 `ops/prometheus/`** (또는 신규 `ops/prometheus/rules/backup-alert.yaml`)
    - `KubernetesCronJobFailed` 알림 규칙: CronJob `pg-backup` 실패 시 Alertmanager 발화.
    - 기존 ADR-009 Alertmanager 스택에 연결.

### D. Spot Worker 풀 분리 + XAUTOCLAIM 완성 (2차 우선 #1)

15. **신규 `infra/terraform/gke.tf`**
    - `google_container_node_pool` resource (Spot):
      `spot = true`, taint `key=workload, value=audio-worker, effect=NO_SCHEDULE`.
    - `autoscaling { min_node_count = 0; max_node_count = 2 }`.
    - Machine type: `e2-medium` (2 vCPU / 4GB — librosa 워커 메모리 1~2GB).
    - 기존 default 풀(API·Redis 등 상시 서비스)은 on-demand 유지.

16. **신규 `infra/k8s/worker-audio/deployment.yaml`**
    - `tolerations`: `key: workload, operator: Equal, value: audio-worker, effect: NoSchedule`.
    - `affinity.nodeAffinity`: `requiredDuringSchedulingIgnoredDuringExecution` → `workload: audio-worker`.
    - `resources.requests`: `memory: 1Gi, cpu: 500m`. `resources.limits`: `memory: 2Gi, cpu: 1000m`.

17. **수정 `worker-audio/worker_audio/__main__.py`**
    **XAUTOCLAIM reclaim 루프 추가** (Week1 잔여 완성):
    - 메인 `xreadgroup` 루프 N회마다(또는 블록 타임아웃마다) `XAUTOCLAIM analysis:jobs audio-workers {MIN_IDLE_MS} 0-0 COUNT 10` 호출.
    - `MIN_IDLE_MS = 5 * 60 * 1_000` (5분 이상 ack 없는 pending 메시지 reclaim).
    - reclaim된 메시지 재처리. `fields['delivery_count']`(또는 XPENDING 조회) > `MAX_RETRIES(3)` → `XADD analysis:dlq` + `XACK`(DLQ 이동).
    - `config.py`에 `XAUTOCLAIM_MIN_IDLE_MS`, `MAX_RETRIES` 상수 추가.

18. **신규 `worker-audio/tests/test_reclaim.py`**
    - pending 상태 메시지를 `MIN_IDLE_MS` 경과 시뮬레이션 후 `process_pending` 호출 → 재처리 1회 보장.
    - `MAX_RETRIES` 초과 메시지 → `analysis:dlq` 스트림 적재 + `analysis:jobs` pending에서 제거.
    - 정상 처리 메시지는 reclaim되지 않음(독립성).

### E. ArgoCD GitOps 전환 (선택, 2차 #2)

19. **신규 `infra/argocd/app-api.yaml`**
    ArgoCD `Application` 매니페스트 — NestJS API Deployment/Service.
    `syncPolicy.automated: { prune: true, selfHeal: true }`.

20. **신규 `infra/argocd/app-worker-audio.yaml`**
    ArgoCD `Application` 매니페스트 — worker-audio Deployment.

21. **신규/수정 `.github/workflows/deploy.yml`**
    GitHub Actions CD 단계:
    - `docker build → push Artifact Registry` (기존).
    - `kustomize edit set image` 또는 `sed`로 `infra/k8s/` 내 이미지 태그 업데이트 → `git commit && git push`.
    - 실제 클러스터 반영은 ArgoCD pull — Actions에서 `kubectl apply` 제거.

22. **신규 `infra/argocd/README.md`** (계획 문서, 소스 아님)
    ArgoCD 설치, repo 등록, Secret 관리 옵션(SealedSecrets·ExternalSecrets·수동), 드리프트 감지, 롤백 절차, 기존 kubectl 상태와의 충돌 해소 절차(`terraform state import` 또는 ArgoCD `replace` sync).

---

## 작업 순서

> 순서 = 의존성 기준. 각 항목은 테스트·검증 후 독립 커밋.

1. **Rate Limit 강화** (A 섹션, 독립)
   - `ThrottleRedisStorage` 구현 + 유닛 테스트 통과.
   - `app.module.ts` 저장소 교체 + `sessions.controller.ts` upload 쓰로틀러.
   - 로컬 검증: `POST /sessions/upload-url` 11회 → 11번째 429.

2. **GCS Lifecycle 설정** (B 섹션, 독립)
   - `infra/terraform/` 최초 생성(providers·variables·gcs.tf).
   - `terraform init && terraform plan` → 확인 → `terraform apply`.
   - 폴백: `scripts/setup-gcs-lifecycle.sh` 실행.
   - GCS 콘솔 또는 `gsutil lifecycle get` 확인.

3. **백업 CronJob** (C 섹션, B 이후 — 백업 버킷이 Terraform에서 생성되므로)
   - `infra/k8s/` 최초 생성, CronJob + Secret 매니페스트.
   - Secret 주입(kubectl create secret 또는 Sealed Secret).
   - `kubectl create job backup-manual --from=cronjob/pg-backup` → GCS 객체 생성 확인.
   - `scripts/pg-restore-test.sh` 실행 → row count 일치 확인.
   - Alertmanager CronJob 실패 알림 규칙 추가.

4. **XAUTOCLAIM 완성** (D 섹션 중 worker 부분, Spot 풀 전 선행)
   - `__main__.py` XAUTOCLAIM reclaim + DLQ 로직.
   - `test_reclaim.py` 신규 테스트 통과(`pytest worker-audio/tests/`).
   - 로컬 Docker Compose로 pending 시뮬레이션 후 reclaim 확인.

5. **Spot Worker 풀 분리** (D 섹션 중 인프라 부분, 4번 후)
   - `infra/terraform/gke.tf` Spot 노드 풀 추가 → `terraform apply`.
   - `infra/k8s/worker-audio/deployment.yaml` toleration + affinity + 리소스 제한.
   - GKE 노드 drain 시뮬레이션 → 잡 재처리 1회 보장(중복 없음).

6. **ArgoCD GitOps 전환** (E 섹션, 선택 — 위 4항목 완료 후)
   - ArgoCD 클러스터 설치.
   - Application 매니페스트 + repo 등록.
   - GitHub Actions deploy.yml 수정.
   - 드리프트 감지·자동 동기화 확인.

---

## 리스크 / 완화

| 리스크                                                                                                                  | 심각도 | 완화                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **백업 복구 미검증**: pg_dump만 생성하고 restore 미확인 → 실제 장애 시 복구 불가.                                       | HIGH   | `scripts/pg-restore-test.sh` 실행을 Acceptance Criteria 필수 항목으로 포함. 월 1회 수동 리허설 일정화.                                                                                                 |
| **Lifecycle vs 분석 중 충돌**: 분석 완료 전 오디오 삭제 → 워커 GCS 다운로드 실패·세션 `failed` 전락.                    | HIGH   | 삭제 기간 ≥30일(분석 완료는 수분~수시간). `session.status='processing'` 파일은 큐잉 직후이므로 30일 내 완료 보장. 추가 방어: 삭제 기간을 `SIGNED_URL_TTL_SEC`(현재 900s)보다 수백 배 크게 설정 — 충분. |
| **XAUTOCLAIM 미완성 상태로 Spot 풀 도입**: Spot 선점 시 pending 잡 영구 미처리 → 세션 분석 중단.                        | HIGH   | 작업 순서 4(XAUTOCLAIM) → 5(Spot 풀) 강제 순서. XAUTOCLAIM pytest 통과 없이 Spot 풀 적용 금지.                                                                                                         |
| **Rate limit 키 설계 오류**: 인증/익명 혼용·key 충돌 → 타 사용자 limit에 영향.                                          | MED    | 키 포맷 `throttle:{name}:{userId or IP}` — JWT 인증 라우트는 userId, 공개 라우트는 IP 사용. `throttle-redis.storage.spec.ts`에 키 독립성·크로스 사용자 비영향 단언.                                    |
| **ArgoCD 전환 시 드리프트·롤백 충돌**: 기존 kubectl apply 상태와 ArgoCD git 상태 불일치 → 의도치 않은 리소스 삭제·교체. | MED    | 전환 전 `kubectl get all -n default -o yaml` 스냅샷. ArgoCD sync-policy를 초기 `manual`로 시작 → diff 확인 후 `automated` 전환. 기존 리소스와 충돌 시 `argocd app sync --replace` 여부 명시적 결정.    |

---

## 검증 방법

### Rate Limit

- `POST /sessions/upload-url` (인증 토큰 포함) 10회 성공, 11번째 `429 Too Many Requests`.
- 응답 포맷 `{ code, message, data: null }` 유지.
- `redis-cli -p 6380 keys 'sess:throttle:*'` → 키 존재 확인.
- (가능하면) 2개 app 프로세스 환경에서 합산 10회 초과 시 429 — in-memory였다면 각 10회 허용, redis 기반이면 합산 10회에서 차단.

### GCS Lifecycle

- `terraform apply` 후: GCS 콘솔 → Lifecycle 탭에 "Age: 7 days → NEARLINE", "Age: 30 days → Delete" 규칙 확인.
- 또는 `gsutil lifecycle get gs://{bucket}` JSON 출력 확인.
- 폴백 스크립트 경로: `scripts/setup-gcs-lifecycle.sh` 실행 후 동일 확인.

### 백업 CronJob

- `kubectl create job backup-manual --from=cronjob/pg-backup -n default` 실행.
- 완료(Succeeded) 후 `gsutil ls gs://{backup-bucket}/backups/` → `.sql.gz` 객체 존재 확인.
- `scripts/pg-restore-test.sh` → 로컬 Postgres restore → `SELECT count(*) FROM sessions` 원본 일치.
- CronJob 실패 시뮬레이션(잘못된 `DB_HOST`) → Alertmanager 알림 발화 확인.

### XAUTOCLAIM + Spot Worker 풀

- `pytest worker-audio/tests/test_reclaim.py` 통과.
- 로컬 Docker Compose: 메시지 처리 중 워커 프로세스 강제 종료 → 5분 경과 후 재기동 워커가 pending 메시지 reclaim → 세션 `analyzing` → `completed`.
- 중복 처리 없음: `session_metrics` 행 중복 없음(`ON CONFLICT DO UPDATE` 멱등성).
- GKE(가능 시): `kubectl drain {spot-node}` → Spot 선점 시뮬레이션 → 잡 재처리 1회 확인.
- `analysis:dlq` 스트림: `MAX_RETRIES` 초과 메시지 적재 확인.

### ArgoCD (선택)

- ArgoCD UI 앱 `Synced` + `Healthy` 상태 확인.
- 매니페스트 임의 변경 후 ArgoCD `selfHeal: true` → 자동 복원 확인.
- GitHub Actions 빌드 후 이미지 태그 업데이트 커밋 → ArgoCD 자동 동기화 → GKE Pod 업데이트 확인.

---

## Acceptance Criteria (testable)

**필수 — 전부 통과해야 슬라이스 완료**

- [ ] `POST /sessions/upload-url` 10회 성공 → 11번째 `429`. 응답 `{ code, message, data: null }` 포맷.
- [ ] `redis-cli -p 6380 keys 'sess:throttle:*'` → 키 존재 확인.
- [ ] GCS Lifecycle 규칙 적용 확인: "7일 NEARLINE, 30일 Delete" (`gsutil lifecycle get` 또는 콘솔).
- [ ] `kubectl create job backup-manual --from=cronjob/pg-backup` 완료 → GCS에 `.sql.gz` 객체 생성.
- [ ] `scripts/pg-restore-test.sh` 실행 → 핵심 테이블 row count 원본 일치.
- [ ] CronJob 실패 시뮬레이션 → Alertmanager 알림 발화.
- [ ] 기존 테스트(`jest`, `pytest`) 전부 통과(회귀 없음).

**2차 우선 #1 (Spot + XAUTOCLAIM) — 권장**

- [ ] `pytest worker-audio/tests/test_reclaim.py` 통과(pending reclaim + DLQ 적재).
- [ ] 워커 강제 종료 후 5분 내 pending 메시지 자동 reclaim + 세션 분석 완료.
- [ ] 중복 처리 없음: `session_metrics` row 중복 없음.
- [ ] `kubectl get nodes` → Spot 노드 풀 확인 (`e2-medium`, spot 레이블).

**2차 #2 (ArgoCD) — 선택**

- [ ] ArgoCD UI `Synced + Healthy`.
- [ ] 드리프트 감지·자동 복원 확인.
- [ ] GitHub Actions → ArgoCD 자동 동기화 확인.

---

## ADR (이 슬라이스)

- **Decision**: `redis-session`(ioredis) 기반 커스텀 `ThrottlerStorage`로 분산 rate limit. GCS Lifecycle은 Terraform으로 선언(IaC 최초 도입). 백업은 k8s CronJob + pg_dump + restore 리허설. 2차로 Spot 풀(Terraform) + XAUTOCLAIM(ADR-003 완성). ArgoCD는 선택 2차.
- **Drivers**: 멀티유저 공개 서비스 운영 필수 가드레일, ADR-001 비용 방어(Spot), ADR-003 Spot 내성 완성(XAUTOCLAIM), ADR-006 Lifecycle, ADR-010 IaC·GitOps 단계적 실현.
- **Alternatives considered**: `@nestjs-throttler-storage-redis` 패키지(중복 연결·추가 의존성), gsutil 스크립트(ADR-010 미정합), Spot 없는 ArgoCD 선도입(비용 방어 후순위) — 모두 비채택.
- **Consequences**: ThrottlerStorage 보일러플레이트 추가, `infra/terraform/`·`infra/k8s/` 신규 디렉터리, worker `__main__.py` XAUTOCLAIM 로직 추가, ArgoCD 상시 컴포넌트(선택 시).
- **Follow-ups**: XAUTOCLAIM reclaim 횟수·DLQ 길이 Grafana 대시보드, GCS Lifecycle 보존 기간 정책 문서화, 백업 CronJob 자동 리허설(주 1회 CronJob), ArgoCD SealedSecrets 도입, Workload Identity 완전 구성.

---

## 선행 / 연관 문서

- **선행 참조**: `docs/plans/week1-upload-slice.md`(Redis Streams 적재), `docs/plans/week2-audio-metrics-slice.md`(XAUTOCLAIM Follow-up 언급).
- **ADR**: ADR-001(Spot 노드풀), ADR-003(XAUTOCLAIM/DLQ), ADR-006(Lifecycle), ADR-009(Alertmanager), ADR-010(Terraform·ArgoCD).
- **선행(베이스 소유자)**: `infra-terraform-gke-slice.md` — `infra/terraform`·`infra/k8s` 베이스를 이 슬라이스가 **확장**한다(lifecycle_rule·Spot 노드풀·backup CronJob). 교차 계약 C-1(`docs/plans/README.md`) 참조. infra 미선행 시에만 §B의 terraform 부트스트랩을 폴백으로 직접 수행.

---

## Consensus Trail

- **Planner v1 (본 문서)**: 실제 코드 확인 반영(ThrottlerModule in-memory 확인, XAUTOCLAIM 미구현 확인, infra/k8s·terraform 미존재 확인). GCS 객체 키 `users/{userId}/sessions/{sessionId}/...` 실코드 기준. 필수 3항목 + 2차 우선순위 확정.
