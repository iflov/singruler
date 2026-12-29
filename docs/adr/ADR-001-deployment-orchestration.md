# ADR-001 — 배포 타깃 / 오케스트레이션 (Deployment & Orchestration)

- **상태**: Accepted, 2026-12-29 개정(실행 환경을 로컬 Docker Compose로 변경)
- **결정일**: 2026-06-25
- **관련 결정**: ADR-005(DB 배치 — 노드 사이징에 영향), ADR-009(관측성), ADR-010(CI/CD·IaC)

## 개정 (2026-12-29) — 실행 환경을 로컬 Docker Compose로

지금 서비스를 실행하는 기준은 이 절이다. 아래 본문은 2026-06-25에 GKE를 고른 기록이며, 다시 배포할 때의 출발점으로 남긴다.

- **결정**: 당분간 공개 환경을 운영하지 않고, 저장소 루트의 `docker-compose.yml`로 API, 두 워커, 저장소, 관측성을 로컬에서 실행한다. 웹은 `yarn dev`로, 로컬 모델을 쓸 때의 Ollama는 맥에서 따로 띄운다. 결정 3의 kind도 쓰지 않는다.
- **이유**: 2026-07-13에 공개 GKE 환경에서 수직 흐름을 검증했다([검증 기록](../verification/portfolio-readiness-2026-07-13.md)). 그 뒤 클러스터가 없어졌고 2026-12-29에 GCP 결제 연결을 끊었다. 다시 만들면 월 약 $91로 계산되어(2026-12 서울 단가) 아래 제약인 월 약 $70을 넘는다. RAG 모델도 로컬 Ollama로 옮겨(ADR-008) GKE의 워커에서는 닿지 않는다.
- **대안**: GKE 재생성은 위 비용 때문에, 로컬 kind는 배포할 클러스터가 없는데 클러스터 관리만 늘어나기 때문에 고르지 않았다.

로컬에서 바뀌는 것:

| 영역                         | GKE 설계                    | 지금 로컬                                   |
| ---------------------------- | --------------------------- | ------------------------------------------- |
| API·워커                     | Deployment, Spot worker 풀  | Compose 컨테이너                            |
| Postgres·Redis 2개 (ADR-005) | StatefulSet+PVC, Deployment | Compose 컨테이너, Postgres는 이름 있는 볼륨 |
| 오디오 저장 (ADR-006)        | GCS                         | fake-gcs-server, 컨테이너 안에 저장         |
| 관측성 (ADR-009)             | 클러스터에 배포             | Compose의 Prometheus·Grafana·Loki           |
| CI/CD·IaC (ADR-010)          | Terraform, kubectl → ArgoCD | GitHub Actions 검증만, 배포 단계 없음       |
| 웹 (ADR-011)                 | 정적 export → GCS           | `apps/web`에서 `yarn dev`                   |

감수하는 것:

- 오토스케일, Spot 회수, Workload Identity, 로드밸런서는 로컬에서 확인할 수 없다.
- fake-gcs-server는 Signed URL의 서명을 검사하지 않는다. 서명 오류는 로컬 시험으로 잡히지 않는다.
- 로컬에 올린 녹음은 fake-gcs-server 컨테이너 안에만 있다. `docker compose down`으로 컨테이너를 지우거나, fake-gcs-server의 설정이나 이미지가 바뀐 뒤 `docker compose up`이 컨테이너를 새로 만들면 녹음도 사라진다. 멈추기만 하려면 `docker compose stop`을 쓴다. `infra/fake-gcs`는 시작할 때 읽는 초기 데이터 폴더다.
- Postgres 데이터는 이름 있는 볼륨이라 `docker compose down`에는 남고 `docker compose down -v`에는 지워진다. Redis 2개는 이름 있는 볼륨이 없어 `docker compose down` 뒤 다시 띄우면 로그인, 대기 중인 작업, DLQ가 이어지지 않는다. 이미 큐로 보낸 분석 요청은 outbox가 다시 보내지 않으므로 그 세션은 분석되지 않은 채 남을 수 있다.
- 오디오 자동 삭제(Lifecycle)와 pg_dump 백업 CronJob은 로컬에서 돌지 않는다. 로컬 데이터의 정리와 백업은 직접 한다.

`infra/terraform`, `infra/k8s`, `infra/argocd`와 배포 스크립트는 지우지 않지만 지금 실행 경로는 아니다. 다시 배포하려면 결제 연결과 클러스터부터 새로 준비하고(`infra/terraform`은 클러스터를 만들지 않는다) ADR-008에 적은 worker-rag 설정을 정한다.

다시 볼 신호: 공개 주소가 필요해짐, 이 맥 밖의 사용자가 생김, 로컬에서 재현되지 않는 문제를 확인해야 함.

## 컨텍스트

vocal-log는 실 URL로 배포되는 **멀티유저 공개 서비스**이자 유일한 플래그십이다.
목표는 (1) 회사들이 실제로 쓰는 환경에서의 **운영 경험**, (2) JD 우대에 자주 나오는 **K8s/컨테이너/오케스트레이션** 시그널을 이 프로젝트가 직접 짊어지는 것.
제약: **요금 1순위**, 상한 약 **₩100,000/월(~$70)**. AWS 무료 티어는 소진 → GCP.

## 결정

### 1) prod 오케스트레이션 = GKE Standard

- 매니지드 쿠버네티스. **컨트롤플레인은 무료 크레딧으로 커버**, 노드 풀(Compute Engine VM)은 직접 관리.
- Standard를 고른 이유: 목표가 "운영 경험"이고 예산이 허용되므로, **노드 풀·HPA·cluster-autoscaler를 직접 다루는** 더 깊은 경험이 전이력이 높다. (Autopilot은 노드 관리를 위임 → 노드 레벨 학습이 빠짐)

### 2) 노드 풀 = 단계적 진화 (1차 단일 풀 → 2차 Spot worker 풀 분리)

K8s 첫 운영이므로 한 번에 하나씩 쌓는다. 처음부터 다 넣지 않고 단순 → 개선으로 진화시킨다.

**1차 (MVP)**: 단일 노드 풀.

- e2-standard-2 (2 vCPU / 8GB) ×1 + cluster-autoscaler(1→2). API·Redis·Python 워커를 함께 배치.
- 목적: K8s 기본기(Pod·Service·Deployment·HPA) 확립에 집중. 운영 부담 최소화.
- 8GB는 NestJS + Python 워커 + Redis(+경우에 따라 DB)를 베이스라인에서 안전하게 수용.

**2차 (개선)**: worker 전용 노드 풀 분리.

- **default 풀**: on-demand 1대 — API·Redis·시스템(상시 가동, 안정성 필요).
- **worker 풀**: **Spot(preemptible) VM**, autoscale **0→2** — Python 오디오 워커(버스트·내결함성). 평소 0대 → 워커 노드 비용 $0, 잡 쌓이면 Spot 노드 기동.
- **격리**: worker 풀에 **taint**, 워커 Pod에만 **toleration**(+ nodeSelector/affinity). API Pod가 실수로 Spot 노드에 올라가는 사고를 구조적으로 방지.
- 근거: Spot은 수요 몰리면 회수(preemption)되지만, 오디오 잡은 Redis Streams 큐에서 재시도되므로 선점에 내성. API·Redis는 절대 Spot 금지.

**롤백 경로**: 분석 지연이 문제되면 worker 풀의 노드 타입을 **Spot → on-demand**로 전환(노드 타입만 변경). 유연하게 되돌릴 수 있게 설계.

- **주의**: 최종 노드 사이징은 ADR-005(DB 배치)에서 확정. DB를 Cloud SQL로 빼면 클러스터 RAM 압력이 줄어 default 풀을 e2-medium(4GB)으로 다운사이징해 비용 절감 가능.

### 3) 로컬 dev = kind (Kubernetes in Docker)

- **기준: dev/prod parity.** prod가 GKE = 정통(upstream) 쿠버네티스이므로, 로컬도 정통 K8s인 kind로 맞춘다.
- k3d(경량 k3s 기반) 대비: k3s는 기본 Ingress(Traefik)·빌트인 컴포넌트·스토리지 클래스 기본값 등이 정통 K8s와 미묘하게 달라 "로컬은 됐는데 GKE에서 안 됨"을 유발할 수 있음. prod에서 k3s를 안 쓰므로 k3d의 "k3s 일관성" 이점도 무효.
- M5 Pro / 48GB이므로 kind의 상대적 무게는 무관.

### 4) dev/prod parity의 한계 (명시)

parity는 "최대한"이지 "완벽"이 아니다. **GKE 고유 요소는 로컬에서 재현 불가**: 클라우드 LoadBalancer, IAM/Workload Identity, Cloud SQL 연결 등.
→ 작업 분리: **로컬(kind)에서 앱·매니페스트 로직을 잡고, 클라우드 고유 부분은 GKE에서 검증.**

## 비용 (정확한 수치)

- 컨트롤플레인: <cite index="53-1">GKE 무료 티어는 청구 계정당 월 $74.40 크레딧을 주고, 이는 클러스터 1개의 관리 비용을 커버하며 신규·기존 계정 모두에 매달 갱신 적용된다. 단 워커 노드·Pod·스토리지는 별도 과금이다.</cite> → 클러스터 1개면 컨트롤플레인 **$0**.
- 노드: <cite index="47-1">e2-standard-2는 약 $0.067/시간</cite> → 1대 상시 ≈ **$49/월**.
- 로드밸런서: <cite index="47-1">포워딩 룰당 약 $0.025/시간</cite> → LB 1개 ≈ **$18/월**. → ingress-nginx로 **LB 1개만** 쓰거나 NodePort로 최소화.
- 디스크(30GB) ≈ $1–3/월.

**합계(노드 1대 + LB 1개) ≈ $68–70/월 ≈ ₩95–98k** — 상한에 거의 닿음.

**단계별 비용:**

- **1차(단일 풀)**: 노드 1대 상시 + LB 1개 ≈ ₩95–98k. 버스트로 노드 2대가 되면 +$49 → ₩100k 초과(일시적).
- **2차(Spot worker 풀)**: 버스트 노드를 Spot으로 빼면 추가 노드가 **on-demand 대비 60~91% 저렴** → 버스트가 싸지고 평소엔 worker 노드 0대($0). 예산 방어의 핵심.
- LB 최소화(ingress-nginx 1개)와 ADR-005의 DB 배치(Cloud SQL로 빼면 default 노드 다운사이징)로 추가 절감 가능.

## 대안 (검토 후 비채택)

- **GKE Autopilot**: 노드 관리 위임·Pod 단위 과금. 운영 부담 적으나 노드 레벨 경험이 빠지고 상시 Pod면 월 $30–50. → "운영 경험" 목표와 약하게 어긋남.
- **k3s on 단일 VM**: 가장 저렴(~$13–27)하나 매니지드가 아니라 GKE 운영 이력은 안 됨. → 비용 최우선이면 후보였음.
- **Serverless(Cloud Run+Pub/Sub)**: 단일 사용자 버스트엔 가장 정직·저렴하나 **K8s 시그널 없음**. → 유일 플래그십엔 부적합. 향후 2번째 프로젝트의 차별 패러다임 후보.

## 트레이드오프 (감수하는 것)

- Standard는 **노드 수명주기·업그레이드·사이징을 직접 책임**진다. → 그게 곧 증명하려는 운영 경험이므로 감수.
- 예산이 빠듯하다. → Spot worker 풀 + LB 최소화 + (ADR-005에서) DB 배치로 방어.
- parity 불완전(클라우드 고유 요소). → 작업 분리로 관리, ADR에 한계 명시.

## 한 줄 요약 (면접용)

> "유일 플래그십이라 K8s/운영 시그널을 이 프로젝트가 직접 짊어져야 했고, 예산 ₩10만원 안에서 회사들이 실제 쓰는 GKE Standard를 골랐다. 컨트롤플레인은 무료 크레딧으로 덮고 노드는 직접 관리했다. 버스트 워커는 Spot 노드 풀로 분리해 비용을 방어했고, 로컬은 dev/prod parity를 위해 정통 K8s인 kind로 맞추되 클라우드 고유 요소(LB·Workload Identity)는 재현 불가임을 인지하고 GKE에서 검증했다."
