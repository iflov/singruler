# ADR-010 — CI/CD · IaC (배포 자동화 & 인프라 코드화)

- **상태**: Accepted
- **결정일**: 2026-06-25
- **현재 실행 환경**: 2026-12-29부터 로컬 Docker Compose(CI는 검증만 하고 이미지 푸시·배포 단계 없음). 이 문서의 GKE·GCP 내용은 배포할 때의 설계다. [ADR-001 개정](ADR-001-deployment-orchestration.md) 참고
- **관련 결정**: ADR-001(GKE·노드풀), ADR-002(barebones 스캐폴드), ADR-009(관측성 — 클러스터 상시 컴포넌트 부담)

## 컨텍스트

플래그십 목표가 **운영 경험**. 운영 자동화(CI/CD)와 인프라 코드화(IaC)는 그 핵심이자 JD 우대 단골.
출발점 barebones에 `bitbucket-pipelines.yml`이 있으나, 코드는 GitHub에 두므로 GitHub Actions로 간다.

## 결정

### 1) IaC = Terraform

- GKE 클러스터·노드 풀·GCS 버킷·IAM(Workload Identity 포함)·Artifact Registry를 **Terraform으로 코드화**.
- 근거: 클러스터를 손으로 클릭해 만들지 않고 코드로 선언 → 재현 가능(ADR-001의 "재현 가능 인프라"), 운영 성숙도 시그널, JD 우대 단골.
- Cloud SQL 이전(ADR-005) 시에도 Terraform 모듈로 흡수 가능.

### 2) CI = GitHub Actions

- 파이프라인: `lint → typecheck → test → 도커 이미지 빌드 → Artifact Registry 푸시`.
- 이미지 저장소는 GCP이므로 **Artifact Registry**.

### 3) CD = 단계적 (kubectl apply → ArgoCD GitOps)

ArgoCD는 "써보고 싶다"가 아니라 **플래그십 정체성(GKE 운영 경험)과 정면으로 일치**하므로 채택 정당화됨(RabbitMQ와 다른 점: 기능을 실제로 쓴다). 단 학습·리소스 부담 때문에 단계적으로.

**1차**: 배포를 **GitHub Actions에서 `kubectl apply`** 로 단순하게(push 방식). 먼저 K8s 배포가 도는 것을 확립.

**2차**: 배포를 **ArgoCD(GitOps)** 로 전환.

- Actions는 "빌드·푸시 + 매니페스트 갱신(이미지 태그 업데이트)"까지. 실제 클러스터 반영은 ArgoCD가 Git을 보고 **pull**.
- 얻는 것: Git을 단일 진실로 한 선언적 배포, 자동 동기화, **드리프트 감지·롤백**, UI로 배포 상태 가시화.
- "왜 push(kubectl)에서 GitOps(pull)로 옮겼나"가 운영 진화 서사로 남음.

## 트레이드오프 (감수하는 것)

- ArgoCD가 **클러스터 상시 컴포넌트로 추가**(Prometheus·Grafana·Loki에 이어). 노드 메모리 압박 인지(ADR-009와 동일 우려). → 개인 서비스 규모라 감내, 정 부담되면 1차(kubectl)에 머물 수 있음(롤백 경로).
- GitOps 학습 곡선(App 정의·동기화 정책·repo 구조). → 단계적 도입으로 학습량 분산.
- repo 구조 결정 필요(앱 코드 repo vs 매니페스트 repo 분리 여부)는 2차 진입 시 확정.

## 한 줄 요약 (면접용)

> "인프라는 Terraform으로 코드화해 손클릭 없이 재현 가능하게 했고, CI는 GitHub Actions(lint→test→빌드→Artifact Registry)로 잡았다. CD는 단계적으로 — 처음엔 kubectl apply(push)로 배포를 확립하고, 이후 ArgoCD GitOps(pull)로 전환해 Git을 단일 진실로 한 선언적 배포·드리프트 감지·롤백을 갖췄다. ArgoCD는 단순 호기심이 아니라 GKE 운영 경험이라는 프로젝트 목표와 일치해 채택했고, 학습·리소스 부담은 단계적 도입으로 분산했다."
