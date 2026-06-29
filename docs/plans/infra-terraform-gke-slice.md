# Plan — Infra Slice: Terraform(GKE/GCS/AR/IAM) + k8s 매니페스트 백본 + kubectl CD 1차

> Status: **DRAFT (pending approval)** — 실행 승인 전까지 소스/인프라 코드 변경 없음(본 문서만 작성).
> Scope: ROADMAP **Week 1**의 미구현 인프라 백본을 코드화(ADR-001/005/006/010/011). 이미 구현된 NestJS API(`src/`)·Python 워커(`worker-audio/`)를 GKE에 올릴 수 있게 한다.
> 후속 슬라이스(이 슬라이스가 만든 토대 위에 올라감):
>
> - 관측성 배포(Prometheus/Grafana/Loki): `week2-observability-slice.md`
> - 정적 SPA 호스팅 버킷·CORS 사용: `week2-frontend-trend-chart-slice.md`
> - ArgoCD GitOps 전환·Spot worker 풀·pg_dump→GCS 백업 CronJob: `week4-hardening-ops-slice.md`
>   동기 의존: 배포 순서 계약(**마이그레이션 → 워커**)은 `week2-audio-metrics-slice.md`의 "배포 순서 계약"과 **반드시 일치**.

## 목표 한 줄

`infra/terraform/`로 **GKE Standard 단일 노드풀 + GCS 버킷 2개(오디오/웹) + Artifact Registry + 서비스계정·Workload Identity**를 선언하고, `infra/k8s/`(kustomize base + `kind`/`gke` 오버레이)로 **Postgres StatefulSet+PVC · redis-queue · redis-session · DB 마이그레이션 Job · API Deployment+Service+Ingress · worker-audio Deployment · Secret/ConfigMap**을 코드화한다. CD 1차는 **GitHub Actions가 이미지를 불변 태그(git SHA)로 Artifact Registry에 푸시 → 순서 보장된 `kubectl apply`**. GCS 접근 키는 **어디에도 마운트/하드코딩하지 않고 Workload Identity**로만 얻는다(ADR-006/007). 로컬은 **kind 오버레이**로 동일 매니페스트를 검증한다(ADR-001 parity).

## RALPLAN-DR Summary

### Principles

1. **재현 가능 인프라(ADR-010)**: 클러스터·버킷·IAM을 손클릭 없이 Terraform 선언. `terraform plan`이 진실원.
2. **키리스(keyless) 보안(ADR-006/007, AGENTS.md §5 "시크릿 하드코딩 금지")**: GCS 서비스계정 키 JSON을 Pod/CI에 절대 두지 않는다. 런타임=**Workload Identity**, CI=**Workload Identity Federation(OIDC)**.
3. **dev/prod parity(ADR-001)**: 동일 base 매니페스트 + 오버레이만 분기(`kind`/`gke`). "로컬은 됐는데 GKE에서 안 됨"을 오버레이 경계로 한정.
4. **앱 코드 불변·최소 변경(AGENTS.md §4)**: `src/`·`worker_audio/` 로직은 손대지 않는다. 단 **`worker-audio/Dockerfile`은 부재 → 신규 추가**(배포 전제). env 계약은 코드가 이미 읽는 키에 **맞춘다**(코드를 바꾸지 않는다).
5. **배포 순서가 계약(ADR-005, week2-audio 정합)**: 마이그레이션 Job **Completed** 이후에만 API/워커가 신규 스키마로 부팅. kustomize는 순서를 보장하지 않으므로 **순서를 CD 스크립트로 강제**.

### Decision Drivers (top 3)

1. **키리스 GCS 접근의 실제 동작**: Signed URL 발급(API)·오브젝트 다운로드(워커)가 키 없이 동작해야 함. Signed URL은 키가 없으면 **IAM `signBlob`** 경로를 타므로 `roles/iam.serviceAccountTokenCreator`가 없으면 런타임 실패 → 이 슬라이스 최대 함정(§리스크 HIGH-1).
2. **순서·상태 보장**: Postgres가 Ready여야 마이그레이션, 마이그레이션 Completed여야 API/워커. 단일 `kubectl apply -k`로는 보장 불가 → **순서 스크립트 + `kubectl wait`**가 산출물.
3. **단일 노드 8GB 예산 압박(ADR-001/005)**: Postgres+API+redis×2+worker가 한 노드(e2-standard-2). requests/limits 합이 노드 allocatable을 넘으면 Pending → resources를 명시값으로 고정해야 함.

### Viable Options

**O-매니페스트 관리 — A) kustomize base+overlays(채택)**: 표준 도구, kubectl 내장(`-k`), kind/gke 분기에 충분.

- pros: 의존성 0, ArgoCD(week4)가 kustomize 네이티브 지원 → 전환 매끄러움. cons: 순서/대기 없음 → 배포 스크립트로 보완.
- **B) Helm(비채택)**: 템플릿·hook(weight)으로 순서 가능하나 새 도구·차트 학습 비용. 이 규모 과설계. **C) 생 YAML 복붙(비채택)**: kind/gke 중복·드리프트.

**O-마이그레이션 순서 — A) 순서 보장 배포 스크립트 + `kubectl wait`(채택)**: `scripts/deploy.sh`가 ① infra(ns/secret/cm/pg/redis) apply → ② `kubectl wait pg Ready` → ③ migrate Job apply → ④ `kubectl wait --for=condition=complete job/migrate` → ⑤ api/worker apply. 1차 단순·관측 가능.

- **B) API/워커 initContainer가 Job 완료 폴링(보류→week4)**: RBAC(get job) 필요, ArgoCD sync-wave와 함께 도입이 자연스러움. **C) 순서 무시(비채택)**: 신규 컬럼 INSERT 실패(week2-audio 계약 위반).

**O-시크릿 주입 — A) 평문 `Secret` 매니페스트는 git 미커밋 + `*.example`만 커밋(채택, 1차)**: 실제 Secret은 CD가 생성(`kubectl create secret` from CI env/WIF)하거나 수동 1회. **B) SealedSecrets/SOPS(보류→week4 하드닝)**: GitOps 전환 시 도입. **C) 평문 커밋(비채택, AGENTS.md 위반)**.

**O-이미지 태그 — A) 불변 태그=git SHA(채택)**: 롤백·드리프트 추적 가능, ArgoCD 친화. `latest`는 mutable·재현성 파괴 → 비채택(latest는 dev 편의 보조 태그로만 병기 허용).

**선택: kustomize(base+kind/gke) + 순서 배포 스크립트 + 미커밋 Secret + git SHA 불변 태그 + Workload Identity(런타임)·WIF(CI).**

---

## 인프라 상수·네이밍 (이 슬라이스에서 고정 — 변경 시 ADR/IAM 동반)

> 실제 `project_id`·도메인은 `terraform.tfvars`(미커밋)로 주입. 아래는 **placeholder 규약**.

- **GCP project_id**: `var.project_id` (예시 `singruler-prod`). **region** `asia-northeast3`(서울), **zone** `asia-northeast3-a`(단일 노드 비용 방어).
- **GKE 클러스터**: `singruler-gke`, **release_channel** `REGULAR`, **Workload Identity 풀** `${project_id}.svc.id.goog`(클러스터 `workload_identity_config`로 활성).
- **노드풀**: `default-pool`, **machine_type `e2-standard-2`(2 vCPU/8GB, ADR-001)**, autoscaling **min 1 / max 2**, disk `pd-balanced` 30GB. (Spot worker 풀은 week4.)
- **GCS 버킷(이름은 전역 유일 → project 접두)**:
  - 오디오: `${project_id}-audio` — **비공개**, uniform bucket-level access, **Lifecycle: age>30d → Delete**(ADR-006 §3), 버전닝 off.
  - 웹: `${project_id}-web` — **정적 호스팅용**(ADR-011). 버킷만 생성, **공개 읽기·CORS·website 설정은 `week2-frontend-trend-chart-slice.md` 책임**(이 슬라이스는 placeholder 변수만 노출).
  - Terraform 상태: `${project_id}-tfstate`(부트스트랩, §HIGH-5).
- **Artifact Registry**: `docker` 리포(format=DOCKER, location=region). 이미지 경로 규약:
  - API: `${region}-docker.pkg.dev/${project_id}/docker/singruler-api:${GIT_SHA}`
  - 워커: `${region}-docker.pkg.dev/${project_id}/docker/singruler-worker-audio:${GIT_SHA}`
- **서비스계정(GSA) 2개 + Workload Identity 바인딩**:
  - `singruler-api@…`: `roles/storage.objectAdmin`(오디오 버킷 한정, 조건부) + **`roles/iam.serviceAccountTokenCreator` (자기 자신 대상 — Signed URL signBlob 필수)**. KSA `vocal-log/api`와 `roles/iam.workloadIdentityUser` 바인딩.
  - `singruler-worker@…`: `roles/storage.objectViewer`(오디오 버킷 한정). KSA `vocal-log/worker-audio`와 바인딩.
- **k8s 네임스페이스**: `vocal-log`. **서비스명(= in-cluster DNS, env 계약)**: `postgres`, `redis-queue`, `redis-session`, `api`. (현재 docker-compose는 `redis`지만 ADR-005 정본 명칭 `redis-queue`로 k8s에서 확정 — env로 주입하므로 코드 변경 불필요.)
- **CD 인증**: GitHub Actions ↔ GCP = **Workload Identity Federation**(OIDC provider + `roles/…` 부여된 deployer SA). **GH secrets에 SA 키 JSON 금지**.

---

## 계약면 (Contract Surface — 동기 필수)

매니페스트가 주입하는 env 키는 **이미 배포된 코드가 읽는 키와 정확히 일치**해야 한다(코드는 불변, 매니페스트가 맞춘다).

| #   | 계약 지점                    | 소스 오브 트루스                                                                                               | 주입처(이 슬라이스)                                                                 | 드리프트 위험                                                                                                                       |
| --- | ---------------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **API env 키**               | `src/config/env.validation.ts` (Joi)                                                                           | `infra/k8s/base/api-configmap.yaml` + `secret`                                      | `JWT_ACCESS_SECRET`(min32, **required**) 누락 시 부팅 크래시                                                                        |
| 2   | **워커 env 키**              | `worker-audio/worker_audio/config.py`                                                                          | `infra/k8s/base/worker-configmap.yaml`                                              | 워커는 **`REDIS_URL`·`PG_DSN`(단일 DSN)** 사용 — API의 `REDIS_HOST`/`DB_HOST` 스타일과 **다름**(혼동 금지)                          |
| 3   | **DB 접속**                  | `DB_HOST/DB_PORT/DB_USERNAME/DB_PASSWORD/DB_DATABASE`(API), `PG_DSN`(워커)                                     | ConfigMap(host/port/db) + Secret(password)                                          | API와 워커가 **같은 DB**를 가리켜야 함. `PG_DSN=postgresql://app:<pw>@postgres:5432/app`                                            |
| 4   | **마이그레이션 명령**        | `package.json` `migration:run` → `typeorm-ts-node-commonjs -d src/config/typeorm-data-source.ts migration:run` | `migrate` Job `command`                                                             | **이미지에 `src/`+devDeps(ts-node) 존재해야** 함(현 Dockerfile은 prune 안 함 → OK). prod 빌드 최적화로 src/devDeps 제거 시 Job 깨짐 |
| 5   | **스토리지 모드**            | `STORAGE_ENDPOINT`/`STORAGE_PUBLIC_ENDPOINT` 빈 값이면 실 GCS(ADC) 경로(`storage.py`/Node provider)            | gke 오버레이=`""`(실 GCS+WI), kind 오버레이=fake-gcs URL                            | gke에서 빈 값이어야 WI 경로. 비우지 않으면 fake-gcs로 잘못 라우팅                                                                   |
| 6   | **Workload Identity 바인딩** | Terraform `iam.workloadIdentityUser` 멤버 `serviceAccount:${project}.svc.id.goog[vocal-log/<ksa>]`             | k8s `ServiceAccount` 메타 `iam.gke.io/gcp-service-account` 어노테이션(gke 오버레이) | **KSA 이름·네임스페이스가 양쪽에서 글자까지 일치**해야 토큰 교환 성립                                                               |
| 7   | **분석 큐**                  | `ANALYSIS_STREAM`/`ANALYSIS_GROUP` (API XADD ↔ 워커 XREADGROUP)                                                | 양 ConfigMap 동일 값                                                                | 값 불일치 시 잡이 큐에 쌓여도 워커가 다른 stream을 소비                                                                             |

→ **계약 검증**: §검증 방법의 "env 계약 점검"(매니페스트 키 집합 ⊇ Joi required 키)과 e2e(kind에서 실제 부팅)로 강제. 단순 "파일 존재"가 아니라 **부팅 성공**으로 단언.

## 변경/추가 파일 · 함수

> 전부 **신규 파일**(앱 소스는 `worker-audio/Dockerfile` 외 불변). 경로는 정확한 정본.

### A. Terraform (`infra/terraform/`)

1. **`infra/terraform/versions.tf`** — `terraform { required_version }`, `required_providers { google ~> 5.x, google-beta }`. **`backend "gcs" { bucket = "${project_id}-tfstate", prefix = "gke" }`**(부트스트랩 후 활성, §HIGH-5).
2. **`infra/terraform/variables.tf`** — `project_id, region(=asia-northeast3), zone, cluster_name, node_machine_type(=e2-standard-2), node_min/max(=1/2), audio_bucket_name, web_bucket_name, audio_retention_days(=30), namespace(=vocal-log), github_repo(WIF용)`.
3. **`infra/terraform/providers.tf`** — google/google-beta provider(project/region).
4. **`infra/terraform/apis.tf`** — `google_project_service`로 필수 API 활성: `container, artifactregistry, iam, iamcredentials, storage, compute, sts`(`iamcredentials`=signBlob, `sts`=WIF).
5. **`infra/terraform/gke.tf`** — `google_container_cluster`(`remove_default_node_pool=true`, `workload_identity_config.workload_pool="${project_id}.svc.id.goog"`, `release_channel=REGULAR`, network 기본 VPC 또는 §아래 network.tf) + `google_container_node_pool`(autoscaling 1→2, machine_type, `workload_metadata_config.mode="GKE_METADATA"`, OAuth scopes 최소).
6. **`infra/terraform/gcs.tf`** — `google_storage_bucket` ×2(audio: uniform access, `lifecycle_rule { condition.age=30, action.type="Delete" }`; web: placeholder, website/CORS는 frontend 슬라이스). (tfstate 버킷은 부트스트랩에서 별도.)
7. **`infra/terraform/artifact_registry.tf`** — `google_artifact_registry_repository`(DOCKER).
8. **`infra/terraform/iam.tf`** — GSA ×2 + 버킷 IAM(`google_storage_bucket_iam_member` objectAdmin/objectViewer) + **`google_service_account_iam_member`(roles/iam.serviceAccountTokenCreator, api-SA가 자기 자신에 — Signed URL signBlob)** + WI 바인딩(`roles/iam.workloadIdentityUser`, 멤버=KSA principal) ×2.
9. **`infra/terraform/wif.tf`** — `google_iam_workload_identity_pool` + `…_provider`(GitHub OIDC, `attribute_condition`으로 `var.github_repo` 한정) + deployer GSA(`roles/container.developer`, `roles/artifactregistry.writer`) + repo principalSet 바인딩. (CI 키리스.)
10. **`infra/terraform/outputs.tf`** — `cluster_name, cluster_endpoint(sensitive), audio_bucket, web_bucket, artifact_registry_repo, api_gsa_email, worker_gsa_email, wif_provider, deployer_sa_email`.
11. **`infra/terraform/terraform.tfvars.example`** — 채워야 할 변수 견본(실제 `terraform.tfvars`는 **미커밋**, `.gitignore`에 `infra/terraform/*.tfvars` 추가).
12. _(선택, 제안)_ **`infra/terraform/network.tf`** — 전용 VPC/서브넷·`google_compute_global_address`(Ingress 고정 IP). 1차는 기본 VPC로 생략 가능 → 문서 "제안"으로만, 채택 시 추가.

### B. k8s 매니페스트 (`infra/k8s/`)

**base (`infra/k8s/base/`)**: 13. **`namespace.yaml`** — `vocal-log`. 14. **`postgres-statefulset.yaml`** — StatefulSet(image `pgvector/pgvector:pg16`) + **headless Service `postgres`** + `volumeClaimTemplates`(PVC, storageClassName은 오버레이가 패치) + readiness `pg_isready` + resources requests/limits. env: `POSTGRES_DB/USER` from ConfigMap, `POSTGRES_PASSWORD` from Secret. 15. **`redis-queue.yaml`** — Deployment(`redis:7.4-alpine`, `--appendonly yes` 검토: 큐 재처리 안정성, ADR-005 메모) + Service `redis-queue`. 16. **`redis-session.yaml`** — Deployment + Service `redis-session`(세션은 휘발 허용 → appendonly off). 17. **`api-configmap.yaml`** — 계약면#1 비밀 아닌 키 전부(NODE*ENV=production, APP_PORT=3000, LOG*\*, REDIS_HOST=redis-queue, REDIS_PORT=6379, SESSION_REDIS_HOST=redis-session, DB_HOST=postgres, DB_PORT, DB_DATABASE, DB_USERNAME, GCS_BUCKET, GCS_PROJECT_ID, STORAGE_PROVIDER=gcs, STORAGE_ENDPOINT(빈값은 오버레이), STORAGE_PUBLIC_ENDPOINT, SIGNED_URL_TTL_SEC, ANALYSIS_STREAM, ANALYSIS_GROUP, **GOOGLE_APPLICATION_CREDENTIALS=""**(WI 사용 시 비움 → ADC가 메타데이터 서버 사용)). 18. **`worker-configmap.yaml`** — 계약면#2 키(**REDIS_URL=redis://redis-queue:6379/0**, **PG_DSN=postgresql://app:<from-secret>@postgres:5432/app** — 비밀번호 주입은 §주의, ANALYSIS_STREAM/GROUP, GCS_BUCKET, GCS_PROJECT_ID, STORAGE_ENDPOINT/PUBLIC_ENDPOINT는 오버레이). 19. **`app-secret.example.yaml`** — `JWT_ACCESS_SECRET`, `DB_PASSWORD`, `POSTGRES_PASSWORD`(=DB_PASSWORD). **`.example`만 커밋**, 실 Secret 미커밋(§O-시크릿). `PG_DSN`에 비밀번호가 박히는 문제 → 워커는 `PG_DSN`을 통째로 Secret으로 주입(평문 host는 ConfigMap, 전체 DSN은 Secret)하는 쪽으로 통일. 20. **`migrate-job.yaml`** — `Job`(이미지=API 동일 SHA, `command: ["yarn","migration:run"]`, env from ConfigMap+Secret, `backoffLimit: 1`, `restartPolicy: Never`). 계약면#4. 21. **`api-deployment.yaml`** — Deployment(이미지=API SHA, 포트 3000, readiness/liveness `/health`(barebones 헬스), env from ConfigMap+Secret, **serviceAccountName: api**, resources) + **Service `api`**(ClusterIP). 22. **`worker-audio-deployment.yaml`** — Deployment(이미지=worker SHA, env from worker ConfigMap+Secret, **serviceAccountName: worker-audio**, resources, replicas 1). Service 불필요(큐 컨슈머). 23. **`api-serviceaccount.yaml` / `worker-serviceaccount.yaml`** — KSA `api`/`worker-audio`(gke 오버레이가 `iam.gke.io/gcp-service-account` 어노테이션 패치 — 계약면#6). 24. **`ingress.yaml`** — API 외부 노출. 1차: GKE 기본 Ingress(GCE) 또는 ingress-nginx(LB 1개, ADR-001 비용). host=`api.<domain>`(placeholder). TLS는 ManagedCertificate(gke) — **정적 SPA(웹 버킷)와 API 도메인 분리**(웹=GCS, API=Ingress). CORS·쿠키 정책 값은 frontend 슬라이스, **도메인/Ingress 골격은 여기서**. 25. **`kustomization.yaml`** (base) — 위 리소스 묶음 + `configMapGenerator`/`secretGenerator` 사용 여부 결정(해시 접미사로 롤링 트리거 가능).

**overlays**: 26. **`infra/k8s/overlays/gke/kustomization.yaml`** + 패치 — storageClass `standard-rwo`(pd-balanced), KSA WI 어노테이션, `STORAGE_ENDPOINT=""`(실 GCS), Ingress/ManagedCertificate, 이미지 태그=AR 경로:SHA, resources(노드 8GB 맞춤). 27. **`infra/k8s/overlays/kind/kustomization.yaml`** + 패치 — storageClass `standard`(kind 기본 local-path), WI 어노테이션 제거, **fake-gcs 매니페스트 포함**(`STORAGE_ENDPOINT=http://fake-gcs:4443`), Ingress→kind ingress-nginx 또는 NodePort, 이미지=로컬 `kind load` 태그. (kind에선 Signed URL signBlob 미사용 → fake-gcs 경로.)

### C. CD / CI (`.github/workflows/`, `scripts/`)

28. **`.github/workflows/deploy.yml`** — on push to `main`: ① lint/typecheck/test/pytest(기존) → ② **WIF로 GCP 인증(키리스)** → ③ API·worker 이미지 빌드 → ④ AR 푸시(태그=`${{ github.sha }}`) → ⑤ `gcloud container clusters get-credentials` → ⑥ **`scripts/deploy.sh`(순서 보장)**.
29. **`scripts/deploy.sh`** — 인자=이미지 SHA. 순서: `kubectl apply`(ns→cm→secret→pg→redis) → `kubectl rollout status statefulset/postgres`(또는 `wait --for=condition=ready pod -l app=postgres`) → migrate Job apply(`kubectl delete job migrate --ignore-not-found` 후 재적용 또는 `--field-manager`) → **`kubectl wait --for=condition=complete --timeout=120s job/migrate`** → api/worker apply → `kubectl rollout status deploy/api`. **이 순서가 배포 순서 계약(week2-audio 정합)의 실행 지점**.
30. **`worker-audio/Dockerfile`** (신규, 앱 디렉터리지만 배포 산출물) — `FROM python:3.12-slim`, `apt-get install -y libsndfile1`(soundfile/librosa 런타임), `pip install -r requirements.txt`(dev/test extras 제외 빌드 인자 검토), `COPY worker_audio ./worker_audio`, `CMD ["python","-m","worker_audio"]`. + `worker-audio/.dockerignore`(tests/.venv/**pycache**/.omc 제외).

### D. 보조/문서

31. **`infra/README.md`** — 부트스트랩 순서(tfstate 버킷 생성 → `terraform init/plan/apply` → `get-credentials` → `scripts/deploy.sh`), kind 로컬 절차(`kind create cluster` → 이미지 `kind load` → `kubectl apply -k overlays/kind`).
32. **`.gitignore` 보강** — `infra/terraform/*.tfvars`, `infra/terraform/.terraform/`, `*.tfstate*`, `infra/k8s/**/secret.yaml`(실 Secret) 무시.

---

## 작업 순서

1. **Terraform 골격**: versions/variables/providers/apis → `terraform validate` 통과(자격증명 없이도). tfvars.example 작성.
2. **GCS/AR/IAM/WIF**: gcs.tf·artifact_registry.tf·iam.tf(signBlob·WI 바인딩 포함)·wif.tf → `terraform validate`. (apply는 승인·자격증명 후.)
3. **GKE**: gke.tf(WI 활성·노드풀) → `terraform plan`(자격증명 가능 시) 무오류.
4. **k8s base**: namespace·postgres(StatefulSet/PVC)·redis×2·configmap×2·secret.example·migrate Job·api·worker·SA·ingress·kustomization → `kubectl kustomize base` 렌더 성공.
5. **overlays**: gke/kind 패치 → `kubectl kustomize overlays/kind`·`overlays/gke` 렌더 성공.
6. **worker Dockerfile** + .dockerignore → 로컬 `docker build` 성공, `docker run`이 import까지 통과.
7. **scripts/deploy.sh** 순서 + `kubectl wait` 계약.
8. **kind e2e(로컬)**: `kind create` → API/worker 이미지 빌드·`kind load` → `kubectl apply -k overlays/kind` → migrate Job Completed → API `/health` 200 → 사인파 wav 업로드→워커→`GET /sessions/:id` 지표 확인(week2-audio e2e 재사용). **앱·매니페스트 로직을 로컬에서 확정**(ADR-001 작업 분리).
9. **deploy.yml**(WIF·빌드·푸시·deploy.sh) → Actions에서 lint/test까지 그린, GCP 인증 스텝은 WIF 구성 후 검증.
10. **GKE 검증(자격증명·승인 후)**: `terraform apply` → `get-credentials` → `scripts/deploy.sh` → `kubectl get pods -n vocal-log` 전부 Running, migrate Job Completed, **실 GCS Signed URL 발급/업로드 1회 성공**(ROADMAP Week1 "실 URL 업로드 1회 성공" 충족).
11. 검증 출력(렌더 결과·`kubectl get`·Job 로그·Signed URL 흐름) 첨부 후 "통과" 선언.

## 리스크 / 완화

- **HIGH-1 — Signed URL 키리스 서명 실패**: WI엔 다운로드용 키가 없음 → GCS Signed URL은 **IAM `signBlob`** 경로를 타며, api-GSA에 `roles/iam.serviceAccountTokenCreator`(자기 자신 대상) + `iamcredentials` API가 없으면 **발급이 런타임에 실패**. 완화: iam.tf에 token-creator 바인딩 + apis.tf에 `iamcredentials` 활성. kind는 fake-gcs라 이 경로 미사용 → **GKE에서만 검증 가능**(ADR-001 parity 한계). Node provider가 signBlob을 자동 사용하는지 §검증에서 실측.
- **HIGH-2 — 마이그레이션 순서 미보장**: kustomize/`kubectl apply -k`는 적용 순서·완료 대기 없음 → API가 신규 컬럼 전에 부팅. 완화: `scripts/deploy.sh`의 `kubectl wait --for=condition=complete job/migrate` 게이트(week2-audio "마이그레이션→워커" 계약의 실행면). 재적용 시 완료된 Job 객체 충돌 → `delete --ignore-not-found` 후 재생성 또는 SHA 접미사 Job명.
- **HIGH-3 — Postgres PVC 영속·스토리지클래스 분기·데이터 유실**: kind(local-path) vs GKE(pd-balanced=`standard-rwo`)가 다름 → storageClass를 base에 박지 말고 **오버레이가 패치**. PVC 오삭제=유실(백업 CronJob은 **week4-hardening-ops-slice.md**) → 1차는 "백업 부재"를 명시 리스크로 남기고 reclaimPolicy/볼륨 보존 주의. StatefulSet 삭제해도 PVC는 남도록(수동 정리 전까지) 문서화.
- **HIGH-4 — 단일 노드 8GB 자원 압박**: PG+API+redis×2+worker requests 합이 allocatable(≈7.x GB) 초과 시 Pod Pending. 완화: 각 Deployment/StatefulSet에 **명시 requests/limits**(예 PG 512Mi/1Gi, API 256Mi/512Mi, worker 512Mi/1Gi(librosa), redis 64Mi/128Mi)로 총합을 노드 한도 내로 고정. autoscaler max 2가 버스트 흡수. 관측성(Prom/Grafana/Loki)·ArgoCD는 후속 슬라이스라 이번 합산서 제외(추가 시 재계산 필요 — week2-observability-slice.md에 인계).
- **MED-5 — 워커 env 계약 혼동 + 이미지 부재**: 워커는 `REDIS_URL`/`PG_DSN`(단일 DSN)을 읽고 API는 `*_HOST` 분리형 → ConfigMap에서 혼용 금지(계약면#2/#3). `worker-audio/Dockerfile` 부재 → 신규 추가, librosa/numba·libsndfile 무게로 이미지 크고 빌드 김 → slim+libsndfile1, 빌드 캐시·멀티스테이지 검토.
- **MED-6 — tfstate 부트스트랩 chicken-egg + WIF**: backend GCS 버킷이 state 저장 전제인데 그 버킷도 IaC 대상 → **부트스트랩 분리**(state 버킷만 `gcloud`/별도 `terraform -backend=false`로 1회 생성 후 backend 활성). WIF 오설정 시 CI 인증 실패 → `attribute_condition`으로 repo 한정, 키 JSON은 끝까지 금지(ADR-007).
- **MED-7 — 이미지 태그·롤링**: `latest` 사용 시 롤백·드리프트 추적 불가 → **git SHA 불변 태그**. ConfigMap 변경이 Pod 재기동을 자동 유발 안 함 → `configMapGenerator` 해시 접미사 또는 배포 시 rollout restart.
- **LOW-8 — Ingress/TLS·도메인**: API(Ingress)와 정적 SPA(GCS 웹 버킷) **도메인 분리** 결정은 여기서, CORS·쿠키 SameSite 값은 frontend 슬라이스. ManagedCertificate 프로비저닝 지연(수 분~) 인지. LB 1개로 비용 방어(ADR-001).
- **LOW-9 — parity 한계(ADR-001 §4)**: LB·Workload Identity·실 GCS signBlob은 kind에서 재현 불가 → 로컬은 fake-gcs·NodePort로 앱/매니페스트 로직만 확정, 클라우드 고유부는 GKE에서 검증. ADR에 한계 명시.

## 검증 방법

- **Terraform**: `terraform fmt -check`, `terraform validate` 무오류. 자격증명 가능 시 `terraform plan` 무오류·예상 리소스 수 확인(파괴 0). apply는 승인 후.
- **kustomize 렌더**: `kubectl kustomize infra/k8s/overlays/kind`·`…/gke`가 에러 없이 완전한 YAML 생성. 이미지·storageClass·WI 어노테이션이 오버레이별로 올바르게 패치됐는지 grep 확인.
- **env 계약 점검**: `env.validation.ts`의 **required 키(JWT_ACCESS_SECRET 등)** ⊆ (api ConfigMap ∪ Secret) 키 집합, `config.py`가 읽는 키 ⊆ worker ConfigMap∪Secret. 누락 시 빨강(스크립트 또는 수동 diff).
- **worker 이미지**: `docker build -f worker-audio/Dockerfile` 성공, `docker run … python -c "import worker_audio, librosa"` 무예외.
- **kind e2e(앱·매니페스트 로직)**: `scripts/deploy.sh`(kind 모드)로 ① 전 Pod Running, ② **migrate Job Completed**(`kubectl logs job/migrate`에 migration 실행 로그), ③ API `/health` 200, ④ 사인파 wav 업로드→워커 분석→`GET /sessions/:id`가 `{code,message,data}`로 지표 반환(week2-audio e2e 재사용), ⑤ 소유자 격리 404 회귀.
- **GKE 검증(클라우드 고유부)**: `kubectl get pods -n vocal-log` 전부 Running/Completed, **실 GCS Signed URL 발급→직접 PUT 업로드 1회 성공**(signBlob 경로 실증), 워커가 실 GCS에서 객체 다운로드(WI ADC) 성공.
- 전부 **실제 실행 출력 첨부** 후 "통과" 선언(추측 금지, AGENTS.md §6/§7).

## Acceptance Criteria (testable)

- [ ] `terraform fmt -check` 무변경, `terraform validate` 무오류. (자격증명 가능 시) `terraform plan` 파괴 0·예상 리소스 생성.
- [ ] `kubectl kustomize overlays/kind`·`overlays/gke` 에러 없이 렌더, 이미지 태그=git SHA(불변), `latest` 단독 사용 없음.
- [ ] 계약면 점검: api ConfigMap∪Secret이 `JWT_ACCESS_SECRET` 포함 모든 Joi **required** 키 충족; worker ConfigMap∪Secret이 `REDIS_URL`·`PG_DSN`·`ANALYSIS_*`·`GCS_*` 충족.
- [ ] `worker-audio/Dockerfile` 빌드 성공 + `import worker_audio, librosa` 무예외.
- [ ] kind: `scripts/deploy.sh` 후 `kubectl get pods -n vocal-log` 전부 Running, **migrate Job `Completed`**, API `/health` 200.
- [ ] kind e2e: 사인파 wav 업로드→워커→`GET /sessions/:id` 지표 반환(응답 포맷 `{code,message,data}`), 소유자 격리 404 회귀.
- [ ] Secret 평문 미커밋(`.example`만), `*.tfvars`·`*.tfstate` `.gitignore` 처리. GH/Pod 어디에도 GCS SA 키 JSON 없음(WI/WIF만).
- [ ] (GKE, 자격증명·승인 후) 전 Pod Running·Job Completed, **실 GCS Signed URL 업로드 1회 성공**(ROADMAP Week1 산출물), 워커 실 GCS 다운로드 성공.

## ADR (이 슬라이스)

- **Decision**: ROADMAP Week1 인프라 백본을 **Terraform(GKE Standard 단일 풀 + GCS 오디오/웹 버킷 + Artifact Registry + GSA·Workload Identity·WIF) + kustomize(base + kind/gke 오버레이) k8s 매니페스트(Postgres StatefulSet+PVC·redis-queue·redis-session·migrate Job·API+Ingress·worker-audio·Secret/ConfigMap)**로 코드화. CD 1차는 **GitHub Actions(WIF 키리스) → git SHA 불변 태그 빌드/푸시 → 순서 보장 `kubectl apply`**. GCS 접근은 키리스(런타임 WI, CI WIF, Signed URL은 IAM signBlob).
- **Drivers**: 재현 가능 인프라(ADR-010), 키리스 보안(ADR-006/007), dev/prod parity(ADR-001), 배포 순서 계약(ADR-005·week2-audio 정합), 단일 노드 예산(ADR-001/005).
- **Alternatives considered**: Helm(과설계), 생 YAML(드리프트), initContainer Job 폴링(→week4 ArgoCD sync-wave와 함께), SealedSecrets/SOPS(→week4), `latest` 태그(재현성 파괴), SA 키 JSON 마운트(보안 위반) — 모두 비채택/후행.
- **Why chosen**: 슬라이스 폭을 "앱 코드 불변 + 배포 가능"으로 유지하면서 보안(키리스)·순서(마이그레이션 게이트)·parity(오버레이) 세 구멍을 닫고, ArgoCD/Spot/백업(week4)으로의 진화 경로를 매끄럽게 남긴다(kustomize·불변 태그·WIF가 GitOps 전제).
- **Consequences**: `worker-audio/Dockerfile` 신규, IAM에 signBlob/WI 바인딩 필수(누락 시 런타임 실패), 마이그레이션 순서를 배포 스크립트가 책임(kustomize 한계), 단일 노드 자원 합산을 requests/limits로 관리, Secret/tfvars 미커밋 운영 규약 필요, parity 미완(signBlob·LB·WI는 GKE 전용 검증).
- **Follow-ups**: ArgoCD GitOps 전환·Spot worker 풀(taint/toleration)·pg_dump→GCS 백업 CronJob·SealedSecrets(`week4-hardening-ops-slice.md`); 관측성 스택 배포·노드 자원 재계산(`week2-observability-slice.md`); 웹 버킷 website/CORS/공개정책(`week2-frontend-trend-chart-slice.md`); rate limit·오디오 Lifecycle 운영 검증; `apps/` 모노레포 이전; ingress-nginx vs GCE Ingress 최종 택1.

---

## Consensus Trail

- **Planner v1 (본 문서)**: ADR-001/005/006/010/011 정합으로 Terraform+kustomize 백본 + 키리스(WI/WIF) + 순서 보장 배포 스크립트 + kind/gke 오버레이 초안. 발굴한 핫스팟(signBlob, 마이그레이션 순서, PVC 분기, 워커 env 계약/이미지, tfstate 부트스트랩, 단일 노드 자원)을 리스크·계약면에 반영. → Architect/Critic 검토 대기.
