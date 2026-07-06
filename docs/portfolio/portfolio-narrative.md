# SingRuler 포트폴리오 내러티브

## 1. 아키텍처

SingRuler는 GKE 기반 보컬 분석 서비스다. 정적 Next.js SPA가 NestJS API를 호출하고, Signed URL로 오디오를 GCS에 직접 업로드하며, 세션 지표와 피드백을 다시 읽어온다. API는 인증, 사용자 격리, 업로드/세션 API, 피드백 엔드포인트를 담당한다. Redis Streams가 Node API의 작업 제출과 Python 워커를 분리한다. `worker-audio`는 pYIN 지표와 약점 플래그를 추출하고, `worker-rag`는 그 플래그를 입력으로 KB를 검색해 citation이 붙은 근거 기반 피드백을 저장한다.

출처: [docs/ARCHITECTURE.md](../ARCHITECTURE.md), [architecture-diagram.mmd](architecture-diagram.mmd).

## 2. 문제

코인노래방 녹음은 서비스가 원곡 멜로디나 저작권 있는 음원을 소유하지 않기 때문에 안전하게 평가하기 어렵다. 그래서 제품은 원곡 채점을 피하고, 대신 사용자 본인의 추세를 추적한다 — 피치 안정성, 음역, 지속, 유성음 비율, 그리고 세션별 약점 플래그. 공개 멀티유저 서비스이므로 사용자 데이터를 격리하고, API 서버를 통해 녹음이 새지 않게 하며, 개인 운영 예산 안에 머물러야 한다.

RAG는 두 번째 신뢰 문제를 더한다. 피드백은 발성 기법이나 저널 KB 근거에 기반할 때만 유용하다. 그래서 설계는 약한 검색을 생성을 건너뛰거나 `no_evidence`로 저장할 이유로 취급하고, 모델이 지어내게 두지 않는다.

## 3. 해법

핵심 서사는 하나의 파이프라인이다: 업로드 → 지표 → 약점 → citation 피드백.

업로드는 GCS Signed URL을 써서 API가 큰 오디오 파일을 프록시하지 않는다. 업로드 확인 후 API는 세션을 저장하고 Redis Streams의 `analysis:jobs`를 적재한다. 이렇게 Node API와 Python 오디오 워커를 느슨하게 결합하면서도 검사 가능한 큐 경계를 유지한다.

`worker-audio`는 오브젝트를 내려받아 피치 추출기 포트 뒤에서 pYIN 기반 지표를 추출한다. `session_metrics`와 `weakness_flags`를 Postgres에 저장한다. 약점 플래그는 "녹음에서 무슨 일이 있었나"에서 "다음에 무엇을 연습해야 하나"로 이어지는 다리다.

`worker-rag`는 피드백 잡을 읽어 약점 플래그로 쿼리를 만들고, OpenAI `text-embedding-3-large`로 임베딩한 뒤 pgvector 유사도와 `pg_trgm` 어휘 검색을 결합한다. Vertex AI의 Gemini가 엄격한 JSON 피드백을 생성하고, 워커는 검색된 chunk id와 교집합인 citation만 저장한다. 근거가 비었거나 citation이 무효면 `no_evidence`가 된다.

## 4. 트레이드오프

**비용 방어.** 실제 쿠버네티스 운영 경험을 위해 GKE Standard를 골랐지만, 클러스터는 가볍게 유지한다: 프론트엔드 파일은 FE 파드 대신 GCS로, Postgres/Redis는 학습과 예산 통제를 위해 self-host, 폭증하는 워커 작업은 Spot 노드로 옮길 수 있다. ADR-001, ADR-005, ADR-008, ADR-011이 이 축을 담는다.

**운영 신호.** 이 프로젝트는 백엔드 포트폴리오에서 드러나는 운영 표면을 의도적으로 떠안는다: GKE 노드풀, Terraform, 쿠버네티스 매니페스트, Redis Streams, self-host 관측성, 인증 내부. Firebase, Autopilot, 매니지드 로깅은 부담을 줄이겠지만 프로젝트가 증명하려는 운영 이야기의 일부도 함께 없앤다. ADR-001, ADR-007, ADR-009, ADR-010이 이 축을 담는다.

**교체 전에 측정.** pYIN, OpenAI 임베딩, self-host Postgres는 영원한 선택이 아니다. 명시적 교체 트리거와 함께 포트나 마이그레이션 경로 뒤에 둔다: 피치 추출 일관성이 무너지면 CREPE, 검색 recall이 나쁘면 BGE-M3/Solar, self-host stateful 운영이 너무 비싸지면 Cloud SQL. ADR-004, ADR-005, ADR-008이 이 축을 담는다.

**적정 규모의 생략.** RabbitMQ, Elasticsearch, SSR, 트레이싱은 의식적으로 뺐다. Redis Streams가 Node·Python을 아우르는 한 잡 패밀리를 커버하고, pgvector와 `pg_trgm`가 KB 규모를 커버하며, 정적 export가 프론트엔드 클러스터 메모리를 없애고, 트레이싱은 MVP가 분산 복잡도를 정당화할 만큼 커질 때까지 미룬다. ADR-003, ADR-008, ADR-009, ADR-011이 이 축을 담는다.

## 5. 결과

현재 체크아웃에서 검증됨: 인증/업로드/세션 API, pYIN 오디오 지표, 약점 플래그, RAG 피드백 백엔드 계약, worker-rag fake-provider 경로, API/worker-audio/backup/observability용 Terraform과 k8s 매니페스트, ArgoCD 앱 스텁, 로그인·세션·추세용 정적 웹 프리뷰.

최종 공개 포트폴리오 데모 전 아직 남은 것: 실제 공개 GKE URL, worker-rag 배포 매니페스트, 정제된 `docs/portfolio/assets/demo.gif`, 스크린샷, 그리고 업로드와 근거 피드백 카드를 한 브라우저 흐름에서 보여주는 웹 데모 화면. 이것들이 캡처되기 전까지 루트 README는 데모 미디어를 가짜·낡은 자산으로 제시하지 않고 문서화된 후속 작업으로 남긴다.

인터뷰 스토리는 검증된 것에 한정해야 한다: "녹음 업로드, pYIN 지표, 약점 플래그, citation 기반 RAG 피드백을 위한 백엔드와 워커 파이프라인을 만들었다. 현재 웹 앱은 로그인·세션·추세 뷰를 보여주며, 최종 업로드/피드백 데모 캡처는 배포 UI 완성 후 예정이다."
