# 코드 워크스루 — Week1 업로드 슬라이스 (업로드 → 큐 → 워커 → 조회)

> 목적: 직접 짠 코드를 **데이터 흐름 순서**로 읽으며 이해하기 위한 가이드.
> 읽는 법: 이 문서를 왼쪽에, 실제 파일을 오른쪽에 띄우고 `파일:라인`을 따라가세요.
> 한 줄 요약: 로그인 사용자가 **Signed URL로 GCS에 직접 업로드** → API에 **완료 알림** → `sessions` 생성 + **Redis Streams에 잡 적재** → **Python 워커**가 소비해 지표 추출·저장 → `GET`으로 확인.

---

## 0. 전체 그림 (한 장)

```
[클라이언트]                 [NestJS API]              [GCS / fake-gcs]        [Redis Streams]      [Python 워커]        [Postgres]
    |                            |                          |                      |                   |                  |
    |  (1) POST /v1/sessions/upload-url (JWT)               |                      |                   |                  |
    |--------------------------->|                          |                      |                   |                  |
    |                            |- sessions 행 'pending' 저장 -------------------------------------------------------->|
    |                            |- Signed PUT URL 생성       |                      |                   |                  |
    |   { sessionId, uploadUrl } |                          |                      |                   |                  |
    |<---------------------------|                          |                      |                   |                  |
    |                                                       |                      |                   |                  |
    |  (2) PUT 파일 바이트 (uploadUrl, API 우회)              |                      |                   |                  |
    |------------------------------------------------------>| 저장                  |                   |                  |
    |                                                       |                      |                   |                  |
    |  (3) POST /v1/sessions { sessionId }  (confirm)        |                      |                   |                  |
    |--------------------------->|- 소유자 검증               |                      |                   |                  |
    |                            |- status -> 'uploaded' ------------------------------------------------------------>|
    |                            |- XADD analysis:jobs ----------------------------->|                   |                  |
    |   { status:'uploaded' }    |                          |                      |                   |                  |
    |<---------------------------|                          |                      |                   |                  |
    |                                                       |                      |  (4) XREADGROUP   |                  |
    |                                                       |                      |<------------------|                  |
    |                                                       |  download(objectKey) |                   |                  |
    |                                                       |<-------------------------------- 분석 ---|                  |
    |                                                       |                      |  session_metrics INSERT, status->'analyzed'
    |                                                       |                      |  XACK             |----------------->|
    |  (5) GET /v1/sessions/:id                              |                      |                   |                  |
    |--------------------------->|- 소유자 검증 + metric 조인 -------------------------------------------------------- 읽기 ->|
    |  { ..., metric, status }   |                          |                      |                   |                  |
    |<---------------------------|                          |                      |                   |                  |
```

핵심 설계 원칙 4가지(읽으면서 계속 확인):

1. **API는 파일 바이트를 만지지 않는다** — 업/다운로드는 클라이언트↔GCS 직접(Signed URL). API는 메타데이터·큐만 담당.
2. **Node↔Python 경계 = Redis Streams** (ADR-003). Node가 `XADD`, Python이 `XREADGROUP/XACK`.
3. **사용자별 격리** — 모든 세션 접근이 `where {id, userId}`로 소유자 검증.
4. **추상화 뒤로** — 스토리지는 `StoragePort` 인터페이스 뒤에 GCS/로컬-fake 숨김.

---

## 1. 먼저 읽을 5개 (해피 패스)

### ① 진입점 — `src/sessions/sessions.controller.ts`

- 클래스에 `@Controller({ path: 'sessions', version: '1' })` + `@UseGuards(JwtAuthGuard)` → 3개 엔드포인트 **전부 로그인 필수**. (`controller.ts:19-20`)
- 핸들러는 **얇다**. 로직 없이 서비스에 위임만 한다:
  - `POST upload-url` → `createPending` (`:24-27`)
  - `POST ` (confirm) → `confirmUploaded`, `@HttpCode(200)`로 201 대신 200 (`:29-33`)
  - `GET :id` → `getOwnedSession`, `ParseUUIDPipe`로 잘못된 id는 컨트롤러에서 차단 (`:35-41`)
- `@CurrentUser() user: JwtPrincipal` — JWT에서 꺼낸 사용자. `user.userId`가 모든 호출의 첫 인자.
- 💡 **왜 얇은가**: 컨트롤러는 "HTTP ↔ 도메인" 변환만. 비즈니스 규칙은 서비스에. 테스트·재사용이 쉬워짐.

### ② 두뇌 — `src/sessions/sessions.service.ts`

세 메서드가 흐름의 1·3·5단계를 담당.

- **`createPending(userId, dto)` (`:48-73`)** — 업로드 준비
  1. `randomUUID()`로 sessionId를 **미리** 만든다 (`:49`). 객체 키 경로에 들어가야 하므로 DB 자동생성을 안 기다림.
  2. `storage.buildObjectKey(...)`로 GCS 키 경로 생성 (`:50`).
  3. `pending` 상태로 `sessions` 행 저장 (`:51-60`).
  4. `storage.createUploadUrl(...)`로 **PUT용 Signed URL** 발급 (`:62-65`).
  5. `{ sessionId, objectKey, uploadUrl, expiresAt }` 반환 — 클라이언트는 이걸로 GCS에 직접 PUT.
- **`confirmUploaded(userId, sessionId)` (`:75-92`)** — 업로드 완료 알림
  1. `getOwnedOrThrow`로 **소유자 검증** (`:76`).
  2. `pending`이 아니면 거부 — 멱등성/오용 방지 (`:78-80`).
  3. `pending → uploaded`로 전이 후 저장 (`:82-83`).
  4. **`jobsProducer.enqueueAnalysis({...})`** = 여기서 잡이 큐로 (`:85-89`). Node의 책임은 사실상 여기서 끝.
- **`getOwnedSession` (`:94-97`)** → `getOwnedOrThrow` (`:99-115`)
  - `findOne({ where: {id, userId}, relations: {metric:true} })` — **id만이 아니라 userId까지 일치해야** 찾힘. 남의 세션은 `null` → `NotFoundException`(404). 이게 **사용자 격리의 심장**.
  - `relations: {metric:true}` → 1:1 `session_metrics`를 조인해서 가져옴.
- **`toSessionResponse` / `toMetricResponse` (`:117-140`)** — 엔티티(내부)를 응답 DTO(외부)로 변환. `Date`→ISO 문자열, metric 없으면 `null`.
- 💡 의존성 주입(생성자 `:42-46`): `Repository<Session>`(DB), `SessionJobsProducer`(큐), `STORAGE`(스토리지 포트). **서비스는 "무엇을"만 알고 "어떻게"는 주입받은 추상화에 위임.**

### ③ Node→Python 경계 — `src/infra/queue/session-jobs.producer.ts`

- `enqueueAnalysis(job)` → `redisService.xAdd('analysis:jobs', {objectKey, sessionId, userId})` (`:23-29`).
- 스트림명은 env `ANALYSIS_STREAM`(기본 `analysis:jobs`)에서 (`:20`).
- 💡 이 작은 클래스가 **언어 경계의 계약**. 페이로드 3개 필드가 Python이 받을 전부.

### ④ Python 소비자 — `worker-audio/worker_audio/__main__.py`

- `ensure_consumer_group` (`:45-51`): `XGROUP CREATE ... MKSTREAM`. 이미 있으면 `BUSYGROUP` 에러를 **무시**(멱등). consumer group은 "여러 워커가 잡을 나눠 갖되 각 잡은 한 번만" 처리하게 함.
- 메인 루프 (`:23-42`): `XREADGROUP`으로 새 메시지(`>`) 1건씩 블로킹 수신 → `process_message`.
  - `WORKER_ONCE`면 1건 처리 후 종료 (`:33-36, :41-42`) — **e2e/테스트에서 워커를 1회만 돌리는 스위치**.
- `process_message` (`:54-82`): 핵심 처리 시퀀스
  1. `sessionId/objectKey` 꺼냄, 없으면 에러 (`:60-64`).
  2. `mark_processing` → `analyze` → `save_metrics` → **`XACK`** (`:67-70`).
  3. ⚠️ **`XACK`는 성공했을 때만**. 실패하면 `mark_failed`만 하고 ack 안 함 → 메시지가 pending에 남아 후속 재처리 가능(지금은 스텁, 재시도는 Follow-up).
- 💡 "성공 시에만 ack" = at-least-once 처리의 기본. 워커가 중간에 죽어도 잡이 유실되지 않음.

### ⑤ 실제 분석·적재 — `processor.py` → `db.py`

- **`processor.py`**
  - `analyze(config, object_key)` (`:19-21`): `storage.download_object`로 바이트 받아 → `analyze_audio_bytes`.
  - `analyze_audio_bytes` (`:24-39`): soundfile로 읽어 `duration_s`(샘플수/샘플레이트) + `voiced_ratio` 산출.
  - `_estimate_voiced_ratio` (`:42-66`): 20ms 프레임별 RMS 에너지 → 피크의 10% 임계 넘는 프레임 비율. **(Week2에서 pYIN 실지표로 교체 예정 — 지금은 스텁)**
- **`db.py`**
  - `save_metrics` (`:17-34`): **트랜잭션 안에서** `session_metrics` UPSERT(`ON CONFLICT (session_id)`) + `sessions.status='analyzed'`. 재분석해도 1행 유지.
  - `mark_processing`/`mark_failed`: 상태만 갱신.
  - ⚠️ SQL이 `duration_s`, `voiced_ratio`처럼 **snake_case 컬럼명에 직접 의존** → 마이그레이션이 계약. (아래 2장)

---

## 2. 계약(스키마·타입) — "왜 컬럼명이 흩어져도 맞는가"

- **`src/database/migrations/1782372200000-InitSessions.ts`** — **진실의 원천(source of truth)**.
  - `sessions`: status `CHECK` 제약으로 5개 값만 허용(`:17-18`), `user_id` FK CASCADE(`:19-20`).
  - `session_metrics`: `session_id`에 **UNIQUE 인덱스**(`:36-38`) → 세션:지표 = 1:1 강제.
- **`src/sessions/entities/session.entity.ts`** — DB 컬럼 ↔ TS 객체 매핑.
  - 모든 `@Column({ name: 'snake_case' })` ↔ `camelCase` 속성. 예: `object_key` ↔ `objectKey` (`:29-30`).
  - `@OneToOne(() => SessionMetric ...)` (`:47-48`)가 서비스의 `relations:{metric:true}`를 가능케 함.
- **`src/sessions/entities/session-metric.entity.ts`** — `duration_s`↔`durationS` 등 (`:24-28`). nullable: 워커 분석 전엔 행이 없거나 값이 빌 수 있음.
- 💡 **언어 간 계약의 핵심**: Python `db.py`는 ORM 없이 **생 SQL로 snake_case 컬럼**을 쓴다. TS 엔티티의 `name:` 값과 **글자 그대로 일치**해야 함. 마이그레이션이 양쪽의 공통 기준. (그래서 Week2 플랜에서 "컬럼 추가 시 6곳 동기"를 강조)

### 입력 검증 — `src/sessions/dto/*.dto.ts`

- `create-upload-url.dto.ts`: `class-validator`로 `filename`(비어있지 않은 문자열, ≤255), `contentType`(정규식 `audio/*`만) 강제 (`:4-12`). 잘못된 입력은 서비스 도달 전 400.
- 💡 DTO = "경계에서의 방어선". 컨트롤러 `@Body() dto`에 자동 적용.

---

## 3. 추상화와 전역 규칙 — "왜 이렇게 짰나"

### 스토리지 포트 — `src/storage/`

- **`storage.port.ts`**: `STORAGE` 심볼 토큰 + `StoragePort` 인터페이스(`buildObjectKey`/`createUploadUrl`/`createDownloadUrl`) (`:1-17`). 서비스는 **이 인터페이스만** 의존.
- **`gcs-storage.provider.ts`**: 실제 구현.
  - `buildObjectKey` (`:30-33`): `users/{userId}/sessions/{sessionId}/recording.ext` — **키에 userId 포함**(소유 추적·격리, ADR-006).
  - `createUploadUrl` (`:35-53`): 운영은 `@google-cloud/storage`의 **V4 Signed URL**(`action:'write'`), 로컬은 `isLocalFakeStorage()`면 fake-gcs용 URL을 직접 조립(`:38-43`, `buildLocalFakeUrl :74-99`).
  - 💡 `STORAGE_ENDPOINT`가 있으면 로컬 fake 모드. fake-gcs는 서명 검증을 안 하므로 가짜 서명 쿼리를 붙여 형태만 맞춤(`:86-87` 주석).
- 💡 **왜 포트?**: 로컬에선 fake-gcs, 운영에선 진짜 GCS를 **서비스 코드 변경 없이** 교체. 테스트도 쉬움. 이게 AGENTS.md "provider 추상화 뒤" 원칙.

### Python 쪽 스토리지 — `worker-audio/worker_audio/storage.py`

- `download_object` (`:11-25`): endpoint(로컬 fake) 있으면 fake-gcs REST(`/storage/v1/b/...?alt=media`)로 받고, 없으면 `google.cloud.storage`로 받음. **Node의 GcsStorageProvider와 대칭** 구조.

### Redis 래퍼 — `src/infra/redis/redis.service.ts`

- `xAdd(stream, fields)` (`:99-116`): `{k:v}`를 ioredis가 원하는 평탄 배열 `[k,v,...]`로 펴서 `XADD stream * ...`. id 못 받으면 에러.
- 💡 `RedisService`는 **2개 인스턴스**로 쓰임: redis-queue(스트림) / redis-session(토큰). producer는 큐 쪽만 사용.
- ⚠️ 함정 포인트: `src/config/redis.config.ts`에서 `keyPrefix`를 `''`로 비웠다. 안 그러면 스트림명이 `app:analysis:jobs`가 돼서 Python(`analysis:jobs`)과 **안 맞는다**. (이 슬라이스에서 바꾼 이유)

### 응답 포맷 `{code,message,data}` — `src/common/interceptors/response.interceptor.ts`

- **컨트롤러는 raw 객체를 반환**하는데 왜 항상 `{code,message,data}`가 나올까?
  - 이 전역 인터셉터가 모든 응답을 가로채(`:38-53`) `{ code: statusCode, message: 'ok'|'error', data }`로 감싼다.
  - 이미 envelope면 그대로(`:44-46`), `@RawResponse`면 안 감쌈(`:40-42`).
- 실패는 `src/common/filters/all-exceptions.filter.ts`가 같은 포맷으로 변환.
- 💡 그래서 핸들러/서비스가 포맷을 신경 안 써도 됨(AGENTS.md §4). 등록은 `app.module.ts`/`app.setup.ts`에서 전역으로.

### 배선 — `src/sessions/sessions.module.ts`

- `imports`: `TypeOrmModule.forFeature([Session, SessionMetric])`(레포지토리 주입) + `StorageModule`(스토리지 제공).
- `providers`: `SessionsService`, `SessionJobsProducer`. `controllers`: `SessionsController`. (`:11-15`)
- 이 모듈이 `app.module.ts`에 등록되어 전체 앱에 연결됨.

---

## 4. 가장 강력한 학습 도구 — e2e를 "실행 가능한 명세서"로

`test/app.e2e-spec.ts`의 업로드 테스트는 위 1~5단계를 **실제로 한 번에** 수행한다:

1. 회원가입/로그인 → accessToken
2. `POST /upload-url` → `uploadUrl`로 **실제 PUT**(fake-gcs)
3. `POST /sessions`(confirm) → 큐 적재
4. `runWorkerOnce()`로 **Python 워커를 spawn**(`WORKER_ONCE=1`) → 1건 처리
5. `GET /:id`로 `status:'analyzed'` + `metric.durationS≈1` + `voicedRatio≥0.98` 단언
6. **다른 사용자**로 `GET /:id` → 404 (소유자 격리 확인)

읽기 팁:

- 1장의 각 단계와 이 테스트의 각 블록을 **나란히** 놓고 보면 "이 함수가 실제로 이렇게 호출되는구나"가 보인다.
- 직접 실행하며 보고 싶으면: `docker compose up -d` 후 `npx jest --config ./test/jest-e2e.json --runInBand`. (이미 통과 확인된 상태)

---

## 5. 직접 손으로 따라가 보기 (이해 점검용 연습)

1. `createPending`이 만든 `objectKey` 한 개를 종이에 적어보기 → `users/<uuid>/sessions/<uuid>/recording.wav` 형태가 나오는지.
2. `confirmUploaded`에서 `status !== 'pending'`이면 왜 막는지 설명해보기 (재요청/중복 큐 방지).
3. 워커가 죽어서 `XACK`을 못 하면 메시지는 어디에 남고, 다음 워커는 어떻게 다시 받나? (consumer group pending → 후속 `XAUTOCLAIM` Follow-up)
4. 남의 `sessionId`로 `GET`하면 코드 어디서 404가 나는가? (`getOwnedOrThrow`의 `where:{userId}`)
5. Week2에서 `pitch_stability_cents` 컬럼을 추가한다면 **몇 개 파일**을 동시에 고쳐야 하나? (힌트: `docs/plans/week2-audio-metrics-slice.md`의 "계약면 6곳")

---

## 6. 용어 미니 사전 (처음 보면 헷갈리는 것)

- **Signed URL**: 일정 시간만 유효한, 특정 객체에 대한 업/다운로드 권한이 담긴 URL. 클라이언트가 이걸로 GCS에 직접 접근 → API가 대용량 파일을 중계하지 않음.
- **Redis Streams / consumer group**: 로그형 메시지 큐. `XADD`로 넣고, consumer group이 `XREADGROUP`으로 나눠 읽고 `XACK`으로 "처리 완료" 표시. ack 안 된 건 pending으로 남음.
- **DI 토큰(`STORAGE` 심볼)**: NestJS가 인터페이스를 직접 주입 못 하므로, 심볼을 키로 "이 토큰엔 이 구현을 넣어라"고 모듈에서 지정.
- **TypeORM 엔티티 vs 마이그레이션**: 엔티티는 코드에서 쓰는 객체 모양, 마이그레이션은 실제 DB 스키마 변경 스크립트. `synchronize:false`라 **마이그레이션이 실제 스키마**.
- **UPSERT (`ON CONFLICT`)**: 있으면 UPDATE, 없으면 INSERT. 재분석해도 metric 행이 중복되지 않게.

---

## 부록 — 읽기 순서 체크리스트

- [ ] ① `sessions.controller.ts` (진입점)
- [ ] ② `sessions.service.ts` (createPending → confirmUploaded → getOwnedSession)
- [ ] ③ `session-jobs.producer.ts` (XADD)
- [ ] ④ `worker_audio/__main__.py` (XREADGROUP → process_message → XACK)
- [ ] ⑤ `worker_audio/processor.py` → `db.py` (분석·적재)
- [ ] 계약: `InitSessions.ts` 마이그레이션 → 엔티티 2개 → DTO
- [ ] 추상화: `storage.port.ts` → `gcs-storage.provider.ts` / `storage.py`
- [ ] 규칙: `response.interceptor.ts` (응답 포맷), `redis.config.ts` (keyPrefix)
- [ ] 명세서: `test/app.e2e-spec.ts` 업로드 테스트 (1~5단계와 나란히)

```

```
