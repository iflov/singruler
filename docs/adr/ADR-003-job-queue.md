# ADR-003 — 잡 큐 / Node↔Python 경계 (Job Queue)

- **상태**: Accepted
- **결정일**: 2026-06-25 (초기 STACK_RATIONALE에서 결정, ADR-005에서 재확인)
- **현재 실행 환경**: 2026-12-29부터 공개 환경 없이 로컬 Docker Compose로 실행한다. 아래 `kubectl` 명령과 배포 순서는 GKE에 배포할 때의 절차이며 지금은 실행할 클러스터가 없다. 큐 결정은 그대로다. [ADR-001 개정](ADR-001-deployment-orchestration.md) 참고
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

## 큐 유실 방지 (2026-12-21, SR-4·SR-8·SR-10·SR-11)

API는 `MAXLEN`과 `STREAM_MAXLEN` 없이 XADD한다. 적체가 예전 길이 제한 10,000건을
넘어도 읽지 않은 잡과 pending 잡의 본문을 유지한다. 길이는 워커가 완료한 잡을
삭제할 때 줄어든다. 옛 항목을 남겨 두면 미처리·pending 잡과 함께 길이에 포함된다.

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
- 기다려도 낫지 않는 피드백 작업 실패는 재시도하지 않고 바로 DLQ로 옮긴다. 아래
  "바로 DLQ로 가는 실패"에 적은 두 경우뿐이고, 나머지 실패는 재시도한다. 요청한
  사용자가 세션 주인이 아닌 작업은 전과 같이 기록만 남기고 ACK 및 삭제한다.
- DLQ에는 본문, 원래 ID, 실패 이유, 전달 횟수를 먼저 기록한다. 오디오의 실패 상태
  기록도 완료한 후 원래 항목을 ACK하고 삭제한다. DLQ 기록 후 원래 항목 정리 전에
  장애가 나면 재수령 및 DLQ 중복이 가능하다.

### 바로 DLQ로 가는 실패 (2026-12-29, SR-42)

오디오 입력을 읽을 수 없거나 길이 제한을 넘으면 첫 시도에서 세션을 `failed`로
기록하고 ACK 및 삭제한다. 이 경우 DLQ는 사용하지 않는다(SR-62). 저장소, DB,
디코더 실행 오류는 재시도하며, 한도를 다 쓰면 DLQ로 옮기고 `processing_failed`를 기록한다.

`worker-rag`는 실패를 두 가지로 나눈다. DLQ의 `failedReason`으로 구분할 수 있다.

| 실패                                                                       | 처리                      | `failedReason`         |
| -------------------------------------------------------------------------- | ------------------------- | ---------------------- |
| Ollama가 404로 답함(모델이 없거나 주소가 틀림)                             | 바로 DLQ                  | `model_not_found`      |
| 모델 응답을 쓸 수 없음(잘린 JSON, 빠진 필드, 임베딩 개수나 차원이 다름 등) | 바로 DLQ                  | `invalid_response`     |
| 연결 거부나 끊김, 시간 초과, 그 밖의 HTTP 오류, 재색인 미완료, DB 오류     | 재시도, 한도를 넘으면 DLQ | `max_retries_exceeded` |

- 앞의 두 경우는 사람이 모델을 받거나 설정을 고치기 전에는 같은 결과가 나올 가능성이
  높다. Ollama 생성은 seed와 temperature를 고정한다. 재시도하면 약 15분 동안 같은 실패를
  되풀이하고 운영자는 그만큼 늦게 안다.
- Vertex 응답도 같은 파서를 쓰므로 해석할 수 없으면 바로 DLQ로 간다. Vertex에는 seed를
  고정하지 않아 다시 시도하면 성공할 수도 있다. 이때는 아래 명령으로 다시 넣는다.
- Ollama를 쓰는 워커는 한 작업의 호출 제한 시간 합(`OLLAMA_TIMEOUT_S` × 호출 수)이
  `XAUTOCLAIM_MIN_IDLE_MS` 이상이거나 제한 시간이 0 이하 또는 유한하지 않은 값이면 시작하지 않는다. 제한 시간 합이 더 길면 처리 중인 작업을 다른
  consumer가 재수령해 두 번 돌 수 있다. 이 검사는 워커가 하나이고 피드백 잡 하나의
  Ollama 호출 제한 시간만 더해 본다. 워커가 둘이면 한 번에 재수령한 묶음(`XAUTOCLAIM_COUNT`)의 뒤쪽
  잡이 기다리다 다시 재수령될 수 있고, 재색인은 조각마다 호출하므로 더 오래 걸릴 수 있다.

버린 대안:

- 모든 실패를 바로 DLQ로: 잠깐 꺼진 Ollama 때문에 실패한 작업도 사람이 다시 넣어야 한다.
- DLQ 자동 재투입: 낫지 않는 작업이 끝없이 돈다.
- API에서 중복 요청 막기: 서버에서 중복을 거절하려면 만료와 동시 요청 처리 규칙이 필요하다.

### 피드백 요청 상태 (SRT-23, SR-69·SR-77)

API는 Postgres에 피드백 요청을 만든 뒤 그 ID로 Redis 작업을 넣는다. 큐 등록에 실패하면
그 요청에 `enqueue_failed`를 기록한다. 워커는 요청 ID와 세션 ID가 모두 맞는 행만
갱신한다. 재시도할 때마다 갱신 시각을 적고, 실패를 기록한 뒤 DLQ에 넣는다. 성공도
기록한 뒤 ACK한다. DB 기록이 실패하면 작업은 pending에 남아 다음 회수 때 기록을
재시도한다. 재투입할 때에도 요청 ID가 유지된다.

웹은 세션 소유자만 읽을 수 있는 최신 요청 상태를 조회한다. 새로고침이나 다른 창에서도
진행과 실패를 확인할 수 있다. 실패가 표시돼도 기존 피드백을 계속 볼 수 있다.

남은 한계는 다음과 같다.

- 큐 등록과 상태 기록은 두 저장소에서 실행된다. 요청을 저장한 직후 API가 종료되면
  `queued`가 남을 수 있다. 웹은 `queued`의 생성 시각 또는 `retrying`의 마지막 갱신
  시각에서 20분이 지나면 응답이 없다고 안내한다. 이때 서버 작업은 계속 처리될 수 있다.
- 피드백 본문은 세션에 속한다. 작업이 겹치면 늦게 끝난 작업이 본문을 갱신할 수 있다.
  완료 여부는 최신 요청 행에서 읽는다. 피드백을 다시 읽는 동안 재색인이 인용을 삭제하면
  서버에서 이전 본문을 다시 받을 수 없다.
- 요청 ID가 없는 예전 큐 작업은 그대로 처리된다. 그 작업의 진행과 실패는 요청 상태로
  조회할 수 없다.

### 배포 순서 및 되돌리기

1. 두 잡 스트림의 group을 `XINFO GROUPS <stream>`으로 확인한다. 설정된 group 하나씩
   존재하는지 확인하고, group을 생성하지 않은 빈 스트림은 워커 시작 후 확인한다.
2. `scripts/deploy-k8s.sh`는 redis-queue rollout 확인 후, API 또는 워커를 적용하기 전에
   redis-queue Pod의 redis-cli로 현재 및 배포할 app-config의 잡 스트림 XLEN을 조회한다
   (기본 `analysis:jobs`, `feedback:jobs`, 설정된 Redis DB와 key prefix 포함).
   각 app-config의 네 값은 한 번의 JSONPath 조회로 가져온다. 끝 표식으로
   셸의 줄바꿈 제거를 막고, 표식을 떼어 낸 뒤 한 줄과 정확히 세 개의 구분자를 검증한다.
   이 배포 경로에서는 stream 이름 또는 key prefix에 `|`이나 줄바꿈이 들어간 설정을
   지원하지 않는다. 현재·배포할 설정 중 하나라도 형식이 맞지 않으면 중단한다.
   조회 실패나 숫자가 아닌 XLEN 응답이면 중단한다. 한 스트림이라도 5,000건 이상이면
   중단하며 최초 배포에서 스트림이 없으면 XLEN 0으로 통과한다.
   5,000은 측정으로 정한 안전치가 아니라 옛 한도 10,000의 절반이다.
   검사와 API rollout 사이에도 적재가 계속될 수 있으므로 유실 방지를 보장하지 않는다.
3. 적체가 많거나 롤링 배포 중 옛 API가 XADD하는 것을 확실히 막으려면 API를 0개로
   줄인다. 이는 서비스 중단이다. XLEN에는 옛 워커가 ACK만 한 잔존 항목도 포함되므로
   길이가 5,000 미만으로 줄지 않을 수 있다. 별도로 승인받아 다음 절차를 사용한다.

   ```bash
   kubectl -n vocal-log scale deployment/api --replicas=0
   kubectl -n vocal-log get deployment api -o jsonpath='{.spec.replicas}'
   kubectl -n vocal-log get pods -l app=api -o name
   # 원하는 새 API 이미지의 DEPLOY_TAG 및 기존 배포 환경 변수를 설정한 상태에서 실행
   QUEUE_PRODUCERS_STOPPED=true ./scripts/deploy-k8s.sh
   ```

   스크립트도 replica 0과 종료 중인 Pod를 포함해 api Pod가 하나도 없는지를 직접
   확인하며, 실패하면 중단한다. XLEN 오류는 이 플래그로 우회할 수 없다. 새 API가
   배포되면 manifest의 replica 수로 복구되어 서비스를 재개한다. 이 절차는 옛 API
   인스턴스가 남아 있을 때의 잘림을 줄이지만, 옛 API 이미지로 복귀한 뒤 그 이미지가
   다시 MAXLEN을 실행하는 데 따른 유실까지 막을 수는 없다.

4. API rollout 완료 후 두 워커를 적용하고 rollout 완료를 확인한다. 옛 워커와 새
   워커가 함께 있는 동안 옛 워커의 ACK 완료 본문은 남을 수 있고 새 워커는 완료한
   항목을 ACK 및 삭제한다. 처리 중 종료한 항목은 재수령된다.
5. 아래 절차로 옛 항목 중 완료 근거가 있는 ID와 승인된 reindex 예외를 정리한다. 경보는
   `app_streams_queue_length > 0`이 30분 지속되면 `StreamsQueueBacklog` warning을 발생시킨다.
   확인하지 못해 남겨 놓은 항목도 길이에 포함되어 경보가 지속될 수 있다.
6. 두 워커의 rollout 확인을 마친 뒤 배포 스크립트는 Prometheus ConfigMap manifest의
   SHA-256을 Deployment의 pod template annotation에 patch하고 rollout을 기다린다. 동일한 manifest는 동일한 checksum을 갖고,
   내용이 바뀌면 Pod가 교체되어 새 규칙을 읽는다. Prometheus 데이터는 emptyDir라
   Pod 교체 시 기존 지표가 사라진다. 배포 후 별도 로컬 포트로 연결하여
   `/api/v1/rules` 응답의 `data.groups[].rules[].name`에 `StreamsQueueBacklog`,
   `StreamsDeadLetter`, `StreamsQueueMetricsUnavailable`이 모두 있는지 확인한다.
   API의 `/v1/system/metrics`에서 네 스트림의 수집 성공 값과 잡·DLQ 길이 지표를 확인한다.
   API와 각 워커의 `ANALYSIS_DLQ_STREAM`, `FEEDBACK_DLQ_STREAM` 설정도 일치해야 한다.

   ```bash
   # 별도 터미널에서 실행하고 유지
   kubectl -n observability port-forward svc/prometheus 19090:9090
   # 다른 터미널에서 확인
   curl --fail --silent --show-error http://127.0.0.1:19090/api/v1/rules |
     python3 -c 'import json,sys; names={r.get("name") for g in json.load(sys.stdin)["data"]["groups"] for r in g["rules"]}; expected={"StreamsQueueBacklog","StreamsDeadLetter","StreamsQueueMetricsUnavailable"}; assert expected <= names, expected - names; print("All queue alerts loaded")'
   ```

7. 새 워커 문제가 발생하면 길이 제한 없는 API를 유지하면서 워커만 옛 이미지로
   되돌린다. `DEPLOY_TAG`는 새 API 태그로 두고 `WORKER_AUDIO_IMAGE`와
   `WORKER_RAG_IMAGE`만 필요에 따라 알맞은 옛 이미지 전체 경로로 지정한다.
   떠 있는 API와 배포할 API가 모두 길이 제한 제거 이후 버전이면 MAXLEN에 의한
   큐 유실 위험은 없다. XLEN 검사는 버전 여부를 알지 못하므로 여전히 적체를
   차단할 수 있다. 이 상황에서 워커만 교체할 때는 새 API를 유지하고 별도 승인 후
   필요한 워커 Deployment의 실제 컨테이너 이미지만 설정한다.

   ```bash
   kubectl -n vocal-log set image deployment/worker-audio worker-audio="$WORKER_AUDIO_IMAGE"
   kubectl -n vocal-log rollout status deployment/worker-audio --timeout=300s
   kubectl -n vocal-log set image deployment/worker-rag worker-rag="$WORKER_RAG_IMAGE"
   kubectl -n vocal-log rollout status deployment/worker-rag --timeout=180s
   ```

   `worker-rag`를 `ResizeKbEmbedding1782378800000` 이전 이미지로 되돌릴 때는 이미지보다
   DB를 먼저 되돌린다. 이미지만 바꾸면 옛 워커가 현재 벡터를 찾지 못해 잡이 실패하거나
   과거 피드백을 "근거 없음"으로 덮고, 문서 해시가 같아 재색인도 건너뛴다.
   1. `worker-rag`를 0개로 줄이고 DB를 백업한다.
   2. 새 checkout에서 `yarn migration:revert`를 한 번 실행한다. 가장 최근 마이그레이션
      하나를 되돌리므로, 그것이 `ResizeKbEmbedding1782378800000`인지 먼저 확인한다.
   3. 옛 이미지로 KB를 재색인한다. 이때 다시 쓴 조각을 인용한 과거 피드백은 지워진다.
      필요하면 1의 백업에서 복원한다.
   4. 재색인이 끝난 뒤 옛 `worker-rag`를 다시 띄운다.

   새 API + 옛 워커는 길이 제한도 본문 삭제도 없어 스트림이 계속 커지는 임시
   상태다. 새 워커 복귀 후 정리 절차를 다시 실행한다.
   옛 API 복귀는 모든 미처리·pending 잡을 소진하고 길이가 다시 한도에 닿지 않는
   조건을 확인한 뒤에만 가능하다. 되돌릴 때도 길이 제한 제거 이후 checkout의
   `scripts/deploy-k8s.sh`를 사용한다. 옛 checkout의 스크립트와
   `kubectl rollout undo deployment/api`에는 XLEN 검사가 없다.
   현재 및 앞으로 배포하거나 되돌릴 모든 API 이미지에서 MAXLEN이 제거되었고 옛
   producer가 다시 실행되는 경로가 없을 때, XLEN 검사의 제거를 별도로 결정할 수 있다.
   이미 지운 항목은 되돌릴 수 없다.

### 경보 한계

현재 Alertmanager가 없어 경보는 Prometheus 화면에만 보인다. 정상 부하에서도 큐가
30분 동안 비지 않으면 `StreamsQueueBacklog`가 발생한다. 재시도하는 실패는 기본 설정에서 약 5분마다
재수령되고 최대 재시도 설정에 따라 약 15분 뒤 DLQ로 빠질 수 있다. 바로 DLQ로 가는
실패는 처음 처리할 때 빠진다. 이 경우 원래 큐의 적체 경보는 발생하지 않을 수 있지만
`app_streams_dlq_length > 0`이 5분 지속되면
`StreamsDeadLetter` warning이 발생한다. 30분이 지나도 DLQ가 비어 있지 않으면 유지된다.

DLQ 경보를 해소하려면 `XRANGE <dlq-stream> - + COUNT 100` 등으로 실패 이유와 원래 ID,
잡 상태를 확인한다. 피드백 작업은 원인을 고친 뒤 `worker-rag`의 재투입 명령으로 다시 넣는다.
명령은 고른 항목을 잡 스트림에 넣고 DLQ에서 지우는 일을 Lua 스크립트 하나로 한다. MULTI는
XADD가 실패해도 XDEL을 실행해 작업이 사라질 수 있어 쓰지 않는다.

```bash
python -m worker_rag.dlq                  # 목록(최대 100건)
python -m worker_rag.dlq <id>             # 넣을 항목 확인, 바꾸는 것 없음
python -m worker_rag.dlq <id> --execute   # 다시 넣고 DLQ에서 지움
```

k8s에서는 앞에 `kubectl -n vocal-log exec deployment/worker-rag --`를 붙인다(실제 클러스터에서
실행해 보지 않았다). 이 명령이 없는 옛 이미지로 워커를 되돌릴 계획이면 그 전에 재투입을
끝낸다. 재시도하는 실패를 고치지 않고 다시 넣으면, DLQ에 다른 항목이 없을 때 경보가 꺼졌다가 약 20분
뒤 다시 켜진다(DLQ로 돌아오는 데 약 15분, 경보의 지속 조건 5분). 주의할 점은 `worker-rag/README.md`의 "실패한 잡 다시 넣기"에 있다.

분석 작업의 DLQ에는 이런 명령이 없다. 다시 넣지 않을 항목은 운영자가 복구 또는 재처리
결과를 확인한 것만 `XDEL <dlq-stream> <id>`로 정리한다. DLQ에 새 실패가 쌓이는지 계속 확인하며 모든 항목을 처리해 XLEN이 0이 되면
경보가 해소된다. DLQ 본문과 소유권 거절 경고 로그에는 내부 사용자 식별자인 `userId`가
포함되며 거절 로그에는 `sessionId`와 메시지 ID도 포함된다. 조회 및 공유는 접근 권한과
기존 로그 보관 기간을 따르고, 거절된 본문은 기존대로 ACK 및 삭제된다.

Redis 수집 실패 시 해당 스트림의 길이와 pending 또는 DLQ 지표의 값을 제외한다.
`app_streams_queue_collect_success{stream}`이 0으로 5분 지속되면
`StreamsQueueMetricsUnavailable` warning이 발생한다. Redis가 응답하지 않으면
적체 및 DLQ 경보가 사라질 수 있으므로 수집 실패 경보를 함께 확인한다. 스트림별 수집은
동시에 수행하고 Redis 명령에는 2초 제한을 둔다. 지표 경로의 Redis 상태 확인과 BullMQ
개수 조회도 시간 제한을 두며, 건강 상태 확인 실패는 0, BullMQ 개수 확인 실패는 값 없음으로
나타난다. Redis를 설정으로 비활성화한 경우에는 큐 길이와 pending, DLQ 길이는 0으로
표시하고 수집 성공 지표는 나타나지 않는다. API 자체가 응답하지 않으면 Prometheus의
`up` 지표도 확인해야 한다. Streams 수집은 BullMQ 활성화 여부와 관계없이 실행한다.

### 옛 항목의 2단계 정리 (SR-11)

배포 후 운영자가 별도 승인받아 실행한다. 후보는 기대 group의 `last-delivered-id` 이하이고
XPENDING에 없는 항목이다. **이 조건만으로 완료를 증명할 수 없다.**
예를 들어 `XGROUP CREATE ... $`로 group을 만들면 한 번도 읽지 않은 기존 항목이
후보에 들어간다. `XGROUP DELCONSUMER`는 consumer의 pending을 제거하여 미완료 항목을
후보로 만들 수 있다. group 재생성, ID 변경, 최초 `$` 생성, DELCONSUMER 이력이
있거나 이력을 알 수 없으면 자동 삭제를 금지하고 완료 근거 확인 없이 apply하지 않는다.
아래의 운영자 승인 reindex 예외만 적용할 수 있다.
정리 중에는 group을 삭제·재생성하거나 ID를 변경하거나 DELCONSUMER하지 않는다.

1. **후보 내보내기 (dry-run)** — Redis를 변경하지 않고 후보의 ID와 본문을 파일로 출력한다.
   기본 모드는 dry-run이며 batch마다 기대 group 이름과 group 하나 전제를 검증한다.
2. **완료 근거 대조** — 운영자가 후보 파일을 확인하여 삭제를 승인할 ID만 별도의
   한 줄당 하나의 ID 목록 파일에 기록한다.
   - 분석: 본문의 `outboxId`가 `analysis_job_receipts`에 존재하면 완료 증명이다.
     DLQ 스트림에 `originalMessageId`가 같은 항목이 있으면 해당 본문이 DLQ에
     보존돼 있음을 확인할 수 있다. 대상 및 본문 일치 여부도 확인한다.
   - 피드백: 항목 시각 이후의 feedback 행은 같은 sessionId의 다른 job이 만든 행일
     수 있다. feedback에는 job 식별자가 없고 세션당 행을 교체하므로 시각만으로
     완료 증명을 할 수 없다. 삭제를 판단하려면 적재·처리 이력을 대조하고, 시각 이후
     적절한 결과가 존재하며 같은 sessionId의 다른 항목이 잡 스트림과 DLQ에 없고
     해당 결과가 후보의 요청 의도(예: force 재생성)와 부합하는지도 확인한다.
     이것은 운영자의 판단이며 완료 증명이 아니다. 근거가 애매하면 남기고 그 건수를
     기록한다. 남은 항목이 길이에 포함되므로 경보가 계속 켜질 수 있다.
   - outboxId가 없는 분석처럼 완료 근거가 없거나 애매한 항목은 남긴다.
   - 옛 reindex 항목은 KB 전체를 다시 맞추는 작업이라 운영자가 삭제를 승인할 수 있고,
     필요하면 reindex를 새로 한 번 실행한다. 이는 애매하면 남긴다는 원칙의 유일한 예외다.
3. **승인 ID만 삭제 (apply)** — 스크립트는 운영자가 넘긴 ID만 고려한다. 빈 목록이면
   삭제 0이다. 각 호출에서 group 조건, 완전한 stream ID 형식, last-delivered-id 이하 및
   pending 부재를 재확인한다. 조건을 어기는 ID가 하나라도 있으면 해당 호출은
   아무것도 삭제하지 않는다. 정수 ID 전체를 문자열로 비교하므로 2^53을 넘는 ID도
   정확히 비교한다. 이미 없는 승인 ID는 삭제 0으로 세므로 재실행해도 안전하다.
   Lua가 확인할 수 없는 실제 완료 여부는 운영자 책임이다. 잘못 승인한 읽혔지만 미완료인
   ID와 `$` 생성으로 건너뛴 ID까지 막을 수는 없다. 호출별 최대 500개를 입력하므로
   이후 호출에 문제가 발견되면 이전 호출의 삭제는 되돌릴 수 없다. 함수는 종료 시
   삭제 건수와 승인 건수를 함께 표시한다. 건수가 다르면 스트림과 승인 목록을 대조한다.
   중간 실패 시 이미 삭제 확인된 건수를 출력하고 종료한다. Redis 응답 유실 등으로
   마지막 호출의 결과를 알 수 없는 경우 이 값은 실제 삭제 건수의 하한이다.

#### Redis 대상 확인

운영 Redis는 ClusterIP다. 별도 터미널에서 6379가 아닌 로컬 포트로 port-forward한다.
아래 명령은 운영 실행 승인 후 사용한다.

```bash
kubectl -n vocal-log port-forward svc/redis-queue 16379:6379
```

저장소 루트의 다른 터미널에서 Pod의 Redis run_id와 로컬 포트의 run_id가 일치하는지
확인한다. 인증이 필요하면 `REDISCLI_AUTH`를 환경에서 설정한다.

```bash
export QUEUE_REDIS_HOST=127.0.0.1
export QUEUE_REDIS_PORT=16379
export QUEUE_REDIS_EXPECTED_RUN_ID="$(kubectl -n vocal-log exec deployment/redis-queue -- redis-cli --raw INFO server | tr -d '\r' | sed -n 's/^run_id://p')"
local_run_id="$(redis-cli -h "$QUEUE_REDIS_HOST" -p "$QUEUE_REDIS_PORT" --raw INFO server | tr -d '\r' | sed -n 's/^run_id://p')"
test -n "$QUEUE_REDIS_EXPECTED_RUN_ID" && test "$local_run_id" = "$QUEUE_REDIS_EXPECTED_RUN_ID"
```

마지막 검사가 성공했을 때만 아래 절차를 진행한다. 아래 함수도 매 호출마다 run_id를
재확인한다. 로컬에서 Redis 7.4 redis-cli와 Python 3을 사용한다.

#### 후보 및 승인 파일

후보에는 userId 등의 정보가 포함된다. 저장소 밖의 운영자 전용 0700 디렉터리에
새 후보 파일을 만들고 0600으로 보관한다. OS가 자동으로 비울 수 있는 TMPDIR이나
/tmp를 운영 후보 보관 위치로 사용하지 않는다. 승인 목록도 같은 디렉터리에 0600
별도 파일로 관리한다. Git worktree 안 경로는 거절한다. 화면이나 통상 로그에는 본문을
출력하지 않으며 후보/삭제/승인 개수와 파일 경로를 출력한다.
정리가 완료되거나 중단된 뒤에도 후보와 승인 ID 파일을 7일간 보관하고, 그 후 별도
절차로 지운다. 7일은 측정 근거가 없는 운영 보관 기간이며, 잘못 승인한 ID의 본문을
수습할 기회를 남기고 userId가 든 파일의 보관 기간을 제한한다.
아래 Bash 함수는 저장소 루트에서 정의한다.

```bash
cleanup_acked() {
  python3 - "$@" <<'PYTHON'
import json
import os
import re
import subprocess
import sys
from pathlib import Path

def cleanup():
    mode, stream, group, filename = sys.argv[1:]
    if mode not in ("dry-run", "apply"):
        raise ValueError("invalid mode")
    root = Path(subprocess.check_output(
        ["git", "rev-parse", "--show-toplevel"], text=True,
        stderr=subprocess.DEVNULL,
    ).strip()).resolve()
    requested_path = Path(os.path.abspath(filename))
    path = requested_path.resolve()
    if requested_path.is_relative_to(root) or path.is_relative_to(root) or subprocess.run(
        ["git", "-C", str(path.parent), "rev-parse", "--git-dir"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    ).returncode == 0:
        raise ValueError("file must be outside Git worktrees")
    if not path.parent.is_dir():
        raise ValueError("parent directory required")

    cli = ["redis-cli", "-h", os.environ["QUEUE_REDIS_HOST"],
           "-p", os.environ["QUEUE_REDIS_PORT"]]
    expected_run_id = os.environ["QUEUE_REDIS_EXPECTED_RUN_ID"]
    script = (root / "src/infra/queue/cleanup-acked.lua").read_text()

    def call(*args):
        info = subprocess.run(cli + ["--raw", "INFO", "server"],
                              capture_output=True, text=True, check=True).stdout
        if not expected_run_id or f"run_id:{expected_run_id}" not in info.splitlines():
            raise ValueError("Redis run_id mismatch")
        output = subprocess.run(
            cli + ["--json", "EVAL", script, "1", stream, group, mode, *args],
            capture_output=True, text=True, check=True,
        ).stdout
        return json.loads(output)

    total = 0
    if mode == "dry-run":
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "w") as output:
                cursor = "-"
                while cursor:
                    entries, cursor = call(cursor, "500")
                    if not isinstance(entries, list) or not isinstance(cursor, str):
                        raise ValueError("invalid dry-run result")
                    for entry in entries:
                        output.write(json.dumps(entry, ensure_ascii=True) + "\n")
                        total += 1
        except BaseException:
            path.unlink()
            raise
    else:
        ids = path.read_text().splitlines()
        try:
            if any(not re.fullmatch(r"(?:0|[1-9][0-9]*)-(?:0|[1-9][0-9]*)", id)
                   for id in ids):
                raise ValueError("invalid approved ID list")
            for start in range(0, max(1, len(ids)), 500):
                deleted = call(*ids[start:start + 500])
                if type(deleted) is not int or deleted < 0:
                    raise ValueError("invalid apply result")
                total += deleted
        except (Exception, KeyboardInterrupt):
            print(f"apply: 삭제 {total} / 승인 {len(ids)} (확인된 하한); file: {path}",
                  flush=True)
            raise
        print(f"apply: 삭제 {total} / 승인 {len(ids)}; file: {path}")
        return
    print(f"{mode}: {total} entries; file: {path}")

try:
    cleanup()
except (Exception, KeyboardInterrupt):
    # Redis errors and malformed responses may contain candidate payloads.
    print("cleanup stopped; verify file path, Redis target and group, and approved IDs",
          file=sys.stderr)
    sys.exit(1)
PYTHON
}
```

실행 예시는 기본 stream/group 이름이다. 실제 설정이 다르면 일치하는 값으로 실행한다.
개인 전용 디렉터리에 후보 파일을 만들고, 운영자가 안전한 열람 환경에서 후보와 완료
근거를 대조하여 승인 목록을 직접 작성한 후 apply한다.

```bash
umask 077
cleanup_root="$HOME/.local/state/singruler/queue-cleanup"
mkdir -p "$cleanup_root"
chmod 700 "$cleanup_root"
cleanup_dir="$(mktemp -d "$cleanup_root/srt-cleanup.XXXXXX")"
cleanup_acked dry-run analysis:jobs audio-workers "$cleanup_dir/analysis-candidates.jsonl"
cleanup_acked dry-run feedback:jobs rag-workers "$cleanup_dir/feedback-candidates.jsonl"
```

완료 근거를 확인한 운영자가 직접 analysis-approved.ids, feedback-approved.ids를
작성한다. 파일 권한과 승인 ID를 확인한 후에만 다음 블록을 실행한다.

```bash
chmod 600 "$cleanup_dir/analysis-approved.ids" "$cleanup_dir/feedback-approved.ids"
cleanup_acked apply analysis:jobs audio-workers "$cleanup_dir/analysis-approved.ids"
cleanup_acked apply feedback:jobs rag-workers "$cleanup_dir/feedback-approved.ids"
# 새 후보 또는 잔여 항목 확인은 새 파일 이름으로 다시 dry-run
cleanup_acked dry-run analysis:jobs audio-workers "$cleanup_dir/analysis-remaining.jsonl"
cleanup_acked dry-run feedback:jobs rag-workers "$cleanup_dir/feedback-remaining.jsonl"
```

정리를 종료하거나 중단한 시점에 보관 시작을 기록한다. 기한 내에는 파일을 보존한다.
정리를 다시 시작했다면 최종 종료 시점을 다시 기록한다.

```bash
touch "${cleanup_dir:?cleanup directory required}/.retention-start"
```

보관 시작 후 7일이 지나면 이 작업의 후보·승인 파일을 아래 별도 블록으로 정리한다.
보관 표시가 없거나 7일이 지나지 않은 경우에는 파일을 지우지 않는다.

```bash
if python3 - "${cleanup_dir:?cleanup directory required}/.retention-start" <<'PYTHON'
import sys
import time
from pathlib import Path

try:
    age = time.time() - Path(sys.argv[1]).stat().st_mtime
except OSError:
    sys.exit(1)
sys.exit(0 if age >= 7 * 24 * 60 * 60 else 1)
PYTHON
then
  rm -f "$cleanup_dir/analysis-candidates.jsonl" "$cleanup_dir/feedback-candidates.jsonl" \
    "$cleanup_dir/analysis-approved.ids" "$cleanup_dir/feedback-approved.ids" \
    "$cleanup_dir/analysis-remaining.jsonl" "$cleanup_dir/feedback-remaining.jsonl" \
    "$cleanup_dir/.retention-start"
  rmdir "$cleanup_dir"
else
  printf '%s\n' '보관 시작 후 7일이 지나야 파일을 삭제할 수 있습니다.'
fi
```

지운 항목은 되돌릴 수 없다. 이번 개발에서는 일회용 로컬 Redis 테스트까지만 수행하며
실제 클러스터 reload와 운영 정리는 검증하지 않았다.
