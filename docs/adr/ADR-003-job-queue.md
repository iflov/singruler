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

## 큐 유실 방지 (2026-12-21, SR-4·SR-7·SR-8)

API는 `MAXLEN`과 `STREAM_MAXLEN` 없이 XADD한다. 적체가 예전 길이 제한 10,000건을
넘어도 읽지 않은 잡과 pending 잡의 본문을 유지한다. 길이는 워커가 완료한 잡을
삭제할 때 줄어들므로 미처리 잡 수를 나타낸다(옛 ACK 완료 항목 정리 이후).

- 각 잡 스트림에는 consumer group이 정확히 하나만 존재해야 한다. 분석은
  `analysis:jobs` / `audio-workers`, 피드백과 재색인은 `feedback:jobs` / `rag-workers`다.
  한 group에 여러 consumer를 둘 수 있다. XDEL은 스트림 전체에서 ID를 삭제하므로
  다른 group이 생기면 그 group의 미처리 항목도 없어질 수 있다.
- 워커는 정상 완료(DB 저장 완료 포함), 이미 처리된 중복(오디오 receipt 및 RAG cached
  feedback), 소유권 거절, DLQ 이동 완료 후 `MULTI` / `XACK` / `XDEL` / `EXEC`를 실행한다.
  XACK으로 pending에서 빼고 XDEL로 본문을 삭제한다. Redis에서 두 명령은 한 번에
  실행되며 다른 명령이 끼어들지 않는다.
- 재시도 가능한 실패 또는 처리 중 워커 종료에서는 ACK와 삭제를 실행하지 않는다.
  pending과 본문이 남아 다른 consumer가 XAUTOCLAIM으로 재수령할 수 있다. Redis의
  트랜잭션은 실행 시 발생한 명령 오류를 롤백하지 않으므로 group 삭제, 재생성,
  ID 변경을 큐 처리와 동시에 수행하지 않는다.
- DLQ에는 본문, 원래 ID, 실패 이유, 전달 횟수를 먼저 기록한다. 오디오의 실패 상태
  기록도 완료한 후 원래 항목을 ACK하고 삭제한다. DLQ 기록 후 원래 항목 정리 전에
  장애가 나면 재수령 및 DLQ 중복이 가능하다.

### 배포 순서 및 되돌리기

1. 두 잡 스트림의 group을 `XINFO GROUPS <stream>`으로 확인한다. 위의 group 하나씩
   존재하는지 확인하고, group을 생성하지 않은 빈 스트림은 워커 시작 후 확인한다.
2. API를 먼저 배포해 길이 제한을 없앤다. 롤링 배포 중 옛 API 인스턴스가 XADD를
   계속하면 여전히 trim이 발생할 수 있으므로 옛 producer를 중지한 것이 확인된 후
   새 producer로 적재를 재개한다. 워커가 교체되기 전에는 ACK된 항목도 일시적으로 남는다.
3. 두 워커를 배포하고 모든 옛 워커가 종료되었는지 확인한다. 새 워커는 완료한 항목을
   ACK 및 삭제한다. 처리 중 항목은 재수령된다.
4. 아래 절차로 옛 ACK 완료 항목을 정리한다. 정리가 완료되면 `XLEN`은 미처리·pending
   잡을 포함하는 큐 길이다. `app_streams_queue_length > 0`이 30분 지속되면
   `StreamsQueueBacklog` warning이 발생한다. 정상 부하에서도 30분 동안 큐가 비지
   않으면 경보가 발생할 수 있다. 현재 Alertmanager가 없어 경보는 Prometheus 화면에만
   보인다.
5. 삭제가 잘못되었거나 group을 하나보다 많이 사용해야 한다면 먼저 enqueue를 멈추고
   새 워커의 삭제 동작을 중지한다. 옛 워커로 되돌릴 경우 ACK 완료 본문이 다시
   누적되므로 길이 경보가 실제 미처리량을 나타내지 않는다. 구 API로 되돌리면 MAXLEN에
   의한 미처리 잡 유실 위험이 다시 생기므로 가능하면 길이 제한이 없는 API를 유지한다.
   구 API 복귀가 필요하면 적재를 중지하고 큐가 소진되었는지 확인한 뒤 복귀한다.
   이미 지운 항목은 코드 롤백으로 되돌릴 수 없다.

### 옛 ACK 완료 항목 1회 정리

배포 후 운영자가 승인받아 대상 Redis에 연결하고, 각 스트림에 group이 정확히 하나
존재하는지 확인한다. 작업 중 group을 변경하거나 삭제하거나 ID를 변경하지 않는다.
스크립트 `src/infra/queue/cleanup-acked.lua`는 매 호출에서 group 수를 확인한다.
현재 group의 `last-delivered-id` 이하인 ID를 일정 개수씩 스캔하고 XPENDING에 없는
항목을 대상으로 삼는다. 읽지 않은 ID는 범위 밖이며 pending ID는 제외한다.
후보 확인 및 XDEL은 동일한 Lua 실행 안에서 이루어져 워커의 명령이 그 사이에
끼어들지 않는다. 기본 모드는 dry-run이다. 스트림이 유지된 상태에서 group을
재생성하거나 임의로 ID를 변경한 이력이 있으면 해당 이력과 처리 결과를 별도로
확인하기 전까지 실행하지 않는다.

저장소 루트에서 대상 queue Redis의 호스트와 포트를 `QUEUE_REDIS_HOST`,
`QUEUE_REDIS_PORT`에 각각 설정한다. 인증이 필요하면 `REDISCLI_AUTH`를 환경에서
설정한다. 아래 Bash 함수로 각 스트림을 확인한다. 스크립트는 후보 수와 다음 스캔
커서를 반환하고, 함수는 전체 후보 수를 출력한다. 한 번에 최대 500개씩 처리한다.

```bash
queue_redis_cli() {
  redis-cli -h "${QUEUE_REDIS_HOST:?queue host required}" -p "${QUEUE_REDIS_PORT:?queue port required}" "$@"
}

cleanup_acked() {
  local stream="$1" mode="${2:-dry-run}" cursor="-" total=0
  local output count next
  while :; do
    output="$(queue_redis_cli --raw --eval src/infra/queue/cleanup-acked.lua "$stream" , "$mode" "$cursor" 500)" || return 1
    count="$(printf '%s\n' "$output" | sed -n '1p')"
    next="$(printf '%s\n' "$output" | sed -n '2p')"
    [[ "$count" =~ ^[0-9]+$ ]] || { printf '%s\n' "$output" >&2; return 1; }
    total=$((total + count))
    [[ -z "$next" ]] && break
    cursor="$next"
  done
  printf '%s\n' "$total"
}

queue_redis_cli XINFO GROUPS analysis:jobs
queue_redis_cli XINFO GROUPS feedback:jobs
cleanup_acked analysis:jobs
cleanup_acked feedback:jobs
```

dry-run 결과를 확인한 뒤 삭제가 승인되었을 때만 다음 명령을 실행한다.

```bash
cleanup_acked analysis:jobs apply
cleanup_acked feedback:jobs apply
cleanup_acked analysis:jobs
cleanup_acked feedback:jobs
```

재실행은 남은 후보만 처리한다. 운영 중 새 워커가 잡을 완료하면 후보 수는
dry-run과 달라질 수 있다. 삭제 작업은 되돌릴 수 없으며, 이번 개발에서 스크립트는
일회용 로컬 Redis에서만 실행한다.
