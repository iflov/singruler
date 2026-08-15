# ADR-003 — 잡 큐 / Node↔Python 경계 (Job Queue)

- **상태**: Accepted
- **결정일**: 2026-06-25 (초기 STACK_RATIONALE에서 결정, ADR-005에서 재확인)
- **관련 결정**: ADR-005(Redis 역할 분리 — `redis-queue`), ADR-001(Spot worker 풀)

## 컨텍스트

오디오 분석은 별도 **Python 워커**가 담당(ADR-004). NestJS API(ADR-002)가 잡을 적재하고 Python이 소비한다. **언어가 다른 두 프로세스 사이의 잡 전달** 방식을 정해야 한다.

## 결정

**Redis Streams + consumer group으로 잡을 전달한다.**

- `XADD`로 적재, consumer group의 `XACK`/pending list로 **ack·재시도·DLQ**를 직접 구현.
- 스트림 분리: `analysis:jobs`(오디오 분석) / `feedback:jobs`(RAG 피드백 생성).
- 저장소는 ADR-005의 **`redis-queue`** 인스턴스(세션·캐시와 분리).
- 분석 enqueue는 세션 상태와 **transactional outbox** 이벤트를 Postgres에 함께 저장한 뒤 publisher가 Streams로 전달한다. 전달은 at-least-once이며 `outboxId` 처리 영수증으로 완료된 중복을 ACK한다.

근거:

- **언어 중립**: BullMQ는 Node 전용이라 Python이 native 소비 불가. Redis Streams는 언어 중립.
- **추가 인프라 0**: Redis가 이미 스택에 있음.
- **분산처리 학습**: ack/retry/DLQ를 직접 구현하는 게 오히려 역량 증명.
- **Spot 내성**: 워커가 선점(preemption)당해도 ack 안 된 잡이 재시도되므로 ADR-001의 Spot worker 풀과 정합.

## 대안 (검토 후 비채택)

- **BullMQ**: Node 전용 → Python native 소비 불가. (Node 내부 작업에만 제한 사용 가능)
- **ZeroMQ**: 저지연이나 잡 영속성·재시도 없음 → 직접 다 구현해야 함.
- **RabbitMQ / 전용 MQ**: 본격적이나 상시 서비스 추가(비용·운영·메모리). 단일 종류 잡엔 라우팅·우선순위가 과함 → 적정 규모 위배. (학습 욕구는 인정하되 이 도메인이 정당화 못 함 → 다음 프로젝트로)
- **Cloud Pub/Sub**: 매니지드지만 GCP 락인 + 상시 pull 워커 구조라 Streams 대비 실익 적음.

## 트레이드오프 (감수하는 것)

- Streams는 완전한 브로커가 아니라 **DLQ·claim 로직(XAUTOCLAIM)을 직접 구현**해야 함. → 추가 인프라 0 + 분산처리 이해 증명으로 상쇄.
- publisher가 XADD 후 outbox 완료 표시 전에 죽으면 중복 전달될 수 있다. 워커의 DB 효과와 `analysis_job_receipts`를 한 트랜잭션에 저장해 중복의 최종 효과를 멱등하게 유지한다.

## 한 줄 요약 (면접용)

> "언어가 다른 Node↔Python 사이라 언어 중립적인 Redis Streams를 골랐다. BullMQ는 Node 전용이라 배제했고, RabbitMQ는 단일 잡엔 과해서 적정 규모로 Streams를 택했다. consumer group으로 ack·재시도·DLQ를 직접 구현해 Spot 워커 선점에도 잡이 유실되지 않게 했다."
