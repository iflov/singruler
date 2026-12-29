# ADR-005 — 데이터 저장 (PostgreSQL + Redis)

- **상태**: Accepted
- **결정일**: 2026-06-25
- **현재 실행 환경**: 2026-12-29부터 로컬 Docker Compose(Postgres와 Redis 2개 모두 컨테이너, 백업 CronJob은 돌지 않음). 이 문서의 GKE·GCP 내용은 배포할 때의 설계다. [ADR-001 개정](ADR-001-deployment-orchestration.md) 참고
- **관련 결정**: ADR-001(노드 사이징), ADR-003(잡 큐), ADR-007(세션/토큰), ADR-008(임베딩 — pgvector 사용처)

## 컨텍스트

멀티유저 공개 서비스. 저장 대상은 (1) 관계형 데이터(사용자·세션·지표·피드백·인증 감사), (2) **벡터 임베딩**(RAG KB), (3) 잡 큐, (4) 리프레시 토큰/세션, (5) 캐시.
우선순위: **비용·학습 우선**(요금 1순위 유지). 단 stateful 워크로드의 운영 리스크를 인지하고 관리한다.

---

## 결정 1 — PostgreSQL: 클러스터 내 self-host

**Postgres 16 + pgvector를 GKE 클러스터 안에 self-host (StatefulSet + PersistentVolume).**

근거:

- **비용·학습 우선**: 매니지드(Cloud SQL) 비용을 피하고, K8s에서 **stateful 워크로드(StatefulSet·PVC·볼륨 수명주기)** 를 직접 다루는 경험을 얻는다. 주니어가 잘 안 하는 영역 → 강한 시그널.
- 관계형 데이터 + 벡터를 **한 DB**에 (pgvector). 별도 벡터 DB 불필요(ADR-008과 연결).

### 필수 안전장치 (stateful이므로)

- **StatefulSet + PVC**(GCP Persistent Disk)로 데이터 영속성 확보.
- **pg_dump → GCS 정기 백업 CronJob** (필수). 자동 백업·PITR을 매니지드처럼 못 받으므로 직접 책임진다.
- 이 백업이 곧 **이전 경로**를 성립시킨다(아래).

### 이전 경로 확보됨 (self-host → Cloud SQL)

"비용·학습으로 self-host하다가, 운영 부담이 커지면 Cloud SQL로 이전"이 실제로 열려 있음:

- <cite index="63-1">Cloud SQL은 pgvector를 정식 지원하며 표준 SQL로 벡터 임베딩을 저장·질의할 수 있다.</cite>
- <cite index="71-1">pgvector는 플래그 없이 `CREATE EXTENSION IF NOT EXISTS vector;` 한 줄로 설치된다.</cite>
- <cite index="67-1">pgvector 호환을 위해 PostgreSQL 15 이상이 권장</cite>이므로, **self-host도 처음부터 PG16으로** 맞춰 dump→import가 깔끔하게 되도록 한다.
- 규모: <cite index="69-1">Cloud SQL의 pgvector는 수천만 벡터까지 잘 동작</cite> — 우리 KB(발성 기법 + 저널)엔 충분.
- 이전 절차: GCS 백업 dump → Cloud SQL import → `CREATE EXTENSION vector` → 연결 문자열 교체.

### 노드 사이징 연결

self-host는 클러스터 RAM을 쓰므로 **ADR-001의 e2-standard-2(8GB) 유지가 맞다.** Cloud SQL로 빼는 날 default 노드를 다운사이징해 비용 절감 가능.

---

## 결정 2 — Redis: 역할별 2개 인스턴스로 분리

한 Redis가 큐+세션+캐시를 겸하면 부하·장애가 한 곳에 몰린다. **2개로 분리:**

- **`redis-queue`**: 잡 큐 전용 (ADR-003 Redis Streams). consumer group ack/재시도/DLQ.
- **`redis-session`**: 리프레시 토큰/세션(ADR-007) + 일반 캐시.

근거:

- **장애·부하 격리**: 캐시 폭주가 세션·큐를 흔들지 않음. 큐 적체가 인증을 막지 않음.
- K8s에서 비용 거의 0: Deployment 2개 + 연결 문자열 분리. 우리 규모(세션 소량·캐시 약간·잡 큐)에선 둘 합쳐 수백 MB.

### 왜 3개(큐/세션/캐시)가 아닌가

세션과 캐시는 성격이 유사(빠른 조회, 휘발성 허용)해 묶어도 무방. 셋으로 쪼개면 관리 포인트만 늘고 이 규모에선 실익이 적다. 세션·캐시가 서로 간섭할 만큼 트래픽이 커지면 그때 분리.

> 영속성 메모: 잡 큐(`redis-queue`)는 재처리 안정성을 위해 AOF 등 영속성 옵션을 켤지 검토. 세션은 회전 구조라 유실 시 재로그인으로 복구(보안상 오히려 안전).

---

## 트레이드오프 (감수하는 것)

- **self-host DB의 운영 책임**(백업·복구·패치·볼륨)을 직접 진다. → 그게 얻으려는 운영 경험. 백업 CronJob으로 리스크 방어.
- PVC 오삭제 = 데이터 유실 위험. → GCS 백업 + (가능하면) 볼륨 스냅샷으로 이중 방어.
- Redis 2개 = 관리 포인트 +1. → 격리 이득이 비용을 상회.

## 한 줄 요약 (면접용)

> "비용·학습 우선이라 Postgres를 클러스터 안에 self-host했고, stateful의 위험을 알기에 StatefulSet/PVC + GCS pg_dump 백업으로 영속성과 이전 경로를 확보했다(Cloud SQL이 pgvector를 지원하니 dump→import로 이전 가능). 관계형과 벡터를 한 DB에 두고, Redis는 큐와 세션+캐시 2개로 나눠 장애·부하를 격리했다."
