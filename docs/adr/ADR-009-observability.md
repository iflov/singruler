# ADR-009 — 관측성 (Observability)

- **상태**: Accepted
- **결정일**: 2026-06-25
- **현재 실행 환경**: 2026-12-29부터 로컬 Docker Compose(Prometheus·Grafana·Loki도 컨테이너). 이 문서의 GKE·GCP 내용은 배포할 때의 설계다. [ADR-001 개정](ADR-001-deployment-orchestration.md) 참고
- **관련 결정**: ADR-001(HPA/autoscaler — 메트릭이 대시보드 핵심), ADR-002(NestJS — barebones 스캐폴드 기반)

## 컨텍스트

플래그십의 목표가 **운영 경험**이고, 모니터링/관측성은 JD 우대 단골. "내가 만든 오토스케일·잡 처리가 실제로 도는 걸 대시보드로 본다"가 운영 경험의 핵심 장면이다.

**중요(전제 변경)**: 출발점인 `iflov/barebones` NestJS 스캐폴드에 관측성 스택이 **이미 구성됨** — `prom-client`(Prometheus 메트릭), `nestjs-pino`+`pino-http`(구조화 로그), **`pino-loki`(로그→Loki 전송)**, Health Check(DB+Redis+Memory+Disk), scrape path `/v1/system/metrics`. 따라서 Loki 도입의 학습·세팅 비용이 사실상 0 → 원래 "로그는 매니지드로 부담 덜자"던 추천의 전제가 사라짐.

## 결정

**메트릭·로그 모두 Grafana 스택으로 self-host. 트레이싱은 보류(OTel 여지만).**

### 1) 메트릭 = Prometheus + Grafana (self-host)

- barebones가 `prom-client`로 노출(`/v1/system/metrics`, prefix `app_`). Prometheus가 scrape, Grafana로 시각화.
- 볼 것: HPA가 의존하는 큐 길이·CPU, Spot 워커 스케일링, 분석 잡 처리량/실패율, API 응답시간(`app_http_request_duration_seconds`).

### 2) 로그 = Loki (self-host, Grafana 통합)

- barebones의 `pino` 구조화 로그를 **`pino-loki`로 Loki에 전송**, Grafana에서 조회.
- 근거: 이미 연동돼 있어 채택 비용 0 + **Grafana 한 곳에서 메트릭+로그 통합** + 벤더 중립(GCP 비종속) + self-host DB·Prometheus와 "직접 운영" 일관성 + LGTM 스택 경험이라는 강한 시그널.
- 비용 관리: Loki 로그 저장 백엔드를 **GCS로** 빼서 저렴하게. 보존 기간 정책 설정.

### 3) 트레이싱 = 보류 (OpenTelemetry 여지만)

- API→큐→워커→DB 분산 트레이싱은 MVP 제외. 처음부터 다 넣으면 학습량 과다.
- 코드에 OTel 계측 지점만 열어두고, 안정화 후 추가.

## dev/prod 구성

- **로컬(barebones)**: docker-compose로 Prometheus/Grafana/Loki 스택 그대로 사용(이미 구성됨).
- **prod(GKE)**: Prometheus/Grafana/Loki를 클러스터에 배포. 로컬과 동일 구성으로 dev/prod parity 유지(ADR-001).

## 트레이드오프 (감수하는 것)

- Loki·Prometheus·Grafana가 GKE에 **상시 컴포넌트로 추가** → 노드 메모리 압박(우리 노드 빠듯). → 개인 서비스 로그량이라 부담 작음 + Loki 저장은 GCS로 분리. 정 부담되면 로그만 Cloud Logging으로 후퇴 가능(롤백 경로).
- 트레이싱 부재 → 분산 흐름 디버깅이 메트릭+로그에 의존. → MVP엔 충분, OTel로 확장 가능.

## 한 줄 요약 (면접용)

> "운영 경험이 목표라 메트릭은 Prometheus+Grafana로 직접 운영했고, 로그도 — 스캐폴드에 pino-loki가 이미 있어 채택 비용이 없었기에 — Loki로 Grafana에 통합해 대시보드 한 곳에서 메트릭·로그를 함께 봤다. self-host DB·Prometheus와 같은 '직접 운영' 결을 로그까지 일관되게 가져간 선택이고, 트레이싱은 과설계를 피해 OTel 여지만 남기고 보류했다."
