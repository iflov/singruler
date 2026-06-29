# Plan — Week2 Slice: weakness_flags 규칙 엔진 + API 노출

> Status: **DRAFT (pending approval)** — 계획 정본. 실행 승인 전까지 소스 미변경.
> Scope: ROADMAP Week 2 의 "지표 → 약점 플래그" 항목. 단일 세션 임계값 규칙 → `weakness_flags` 저장 → API 응답 노출.
> 선행: week2-audio-metrics-slice.md 완료(commit `72e44b5` 이후 구현 확인 — pYIN 지표 전부 저장 중).
> 후행: week3-rag-feedback-slice.md (weakness_flags → RAG 검색 쿼리 입력).

## 목표 한 줄

Python 워커가 pYIN 지표 산출 직후 **단일 세션 임계값 규칙**을 적용해 `weakness_flags`를 `session_metrics` 저장과 **동일 트랜잭션**에서 upsert 저장하고, `GET /sessions/:id` 가 `weaknessFlags` 배열을 응답에 포함한다. **합성 지표 입력 → 기대 tag/severity 단언**으로 규칙 로직을 TDD 검증한다.

## RALPLAN-DR Summary

### Principles

1. **단일 진실원**: weakness 규칙 로직은 **Python 워커 한 곳**에만 존재. API는 저장된 플래그를 읽기만 한다. 계산 중복 금지.
2. **원자성**: `save_metrics` + `save_weakness_flags`는 **단일 트랜잭션**. 지표와 플래그가 분리·불일치하는 순간을 없앰.
3. **멱등 upsert**: `(session_id, tag)` UNIQUE 제약 + `ON CONFLICT DO UPDATE`. 재분석 시 유령 플래그·중복 생성 없음.
4. **None 스킵**: 지표가 `None`(voiced 부족)이면 해당 규칙은 평가하지 않는다. 잘못된 플래그 생성 금지.
5. **analyzer_version 연동**: 임계값 변경 시 `ANALYZER_VERSION` 문자열을 올린다(week2-audio-metrics-slice.md 규칙 계승). 현재 = `"pyin-1"`.

### Decision Drivers

1. **규칙 위치 단일 진실원(HIGH)**: Python 워커가 지표와 규칙을 한 곳에서 처리 → 재계산 없음, 일관성 보장.
2. **멱등 재처리(HIGH)**: 세션 재분석 시 이전 플래그가 조용히 남아 RAG 오염 위험 → upsert 설계가 필수.
3. **None 지표 가드(HIGH)**: voiced 부족 세션에서 규칙을 억지로 평가하면 false positive → 명시적 스킵 처리.

### Viable Options (규칙 적용 위치)

**Option A — Python 워커, 지표 산출 직후 (채택)**

pros: 단일 진실원, 원자 트랜잭션, metrics fresh-in-memory, 저장 후 별도 쿼리 불필요.  
cons: 워커 코드 증가(규칙 모듈 추가) — 하지만 관리 가능.

**Option B — API가 GET 요청 시 지표에서 파생 (비채택)**

pros: 마이그레이션 없음, 빠른 프로토타입.  
cons: 모든 GET마다 재계산, 비즈니스 로직이 API에 누출, SQL 집계(`가장 많이 flagged된 세션`) 불가, 캐시 없으면 성능 부담, 단일 진실원 위반.

**Option C — 별도 패스(추가 큐 잡/워커) (비채택)**

pros: 관심사 분리.  
cons: 운영 복잡도(두 번째 잡 타입, retry semantics, 실패 시 플래그 미생성 상태 방치), 현재 규모에서 과설계.

**채택: Option A (워커 원자 트랜잭션)**

---

## 규칙 정의 (이 슬라이스에서 확정 — 1차값, 합성 근거 필수)

입력: `AudioMetrics` 인스턴스. 출력: `list[WeaknessFlag]`.

### 전역 가드 (모든 규칙 평가 전 체크)

- `voiced_frame_count < MIN_VOICED_FRAMES * 2` (= 6) → **규칙 전체 스킵**, 빈 리스트 반환.  
  근거: 6프레임 미만 = 96ms 미만 발성 — 지표 신뢰도가 낮아 플래그 의미 없음.

### 단일 세션 임계값 규칙 (3개)

| tag              | severity   | 조건                                           | 스킵 조건                                |
| ---------------- | ---------- | ---------------------------------------------- | ---------------------------------------- |
| `unstable_pitch` | `warning`  | `pitch_stability_cents > 50.0`                 | `pitch_stability_cents is None`          |
| `unstable_pitch` | `critical` | `pitch_stability_cents > 150.0`                | `pitch_stability_cents is None`          |
| `narrow_range`   | `warning`  | `dynamic_range_st(f0_min_hz, f0_max_hz) < 4.0` | `f0_min_hz is None or f0_max_hz is None` |
| `short_sustain`  | `warning`  | `longest_sustain_s < 1.0`                      | `longest_sustain_s is None`              |
| `short_sustain`  | `critical` | `longest_sustain_s < 0.5`                      | `longest_sustain_s is None`              |

> ⚠️ 동일 tag에 warning·critical 양쪽이 해당하면 **critical만 저장**(severity 덮어쓰기). `(session_id, tag)` UNIQUE 키 한 행 원칙.

### 임계값 1차값 근거 (합성 신호 대응)

- **unstable_pitch 50.0 cents**: 사인파 440Hz 3초 → `pitch_stability_cents ≤ 5` (테스트 D-10 기준). 50 cents ≈ quarter-tone 편차 = 훈련된 귀에 명확히 들리는 흔들림. 실측 보정 후 ANALYZER_VERSION 상향.
- **unstable_pitch 150.0 cents**: 1.5 semitone jitter = 비브라토가 아닌 발성 불안정.
- **narrow_range 4.0 ST**: 220Hz~262Hz(약 3 ST, 장3도 미만). 합성 글리산도 220→440Hz는 12 ST(week2 테스트) → 플래그 없음. f0_min=220/f0_max=262 입력 → `dynamic_range_st ≈ 3.0` → 플래그.
- **short_sustain 1.0s / 0.5s**: 사인파 3초 → `longest_sustain_s ≥ 2.9s` (테스트 D-10) → 플래그 없음. 0.8s 입력 → warning, 0.4s → critical.

### 다중 세션 비교 규칙 (`high_range_regression`) — **이 슬라이스 범위 밖**

`high_range_regression`은 이전 세션 대비 `dynamic_range_st` 감소 추세 감지가 필요하다.

**현재 불가 이유**: `__main__.py:process_message`(60번째 줄)는 Redis 메시지에서 `sessionId`, `objectKey`만 추출하며 `userId`를 추출하지 않는다. 회귀 감지를 위해 사용자의 이전 세션 `session_metrics`를 쿼리하려면 `userId` 전달 + DB 조회 로직이 필요하고, 원자 트랜잭션 범위를 넘어 복잡도가 높아진다.

**이 슬라이스에서 미구현, 후행에서 결정**:

- 워커 메시지에 `userId` 추가 전달 후 회귀 규칙 추가 **또는**
- API의 `/trends?metric=` 엔드포인트에서 추세를 파생해 별도 flag 없이 클라이언트에 노출.
- 결정은 week3-rag-feedback-slice.md 계획 시 확정.

### evidence jsonb 스키마 계약 (이 슬라이스에서 확정)

```jsonc
{
  "metric": "<AudioMetrics 필드명>", // "pitch_stability_cents" 등
  "observed": 65.3, // 실측값 (float | null)
  "threshold": 50.0, // 적용된 임계값
  "comparator": ">", // ">" | "<"
  "analyzer_version": "pyin-1", // ANALYZER_VERSION 상수값
}
```

이 계약면은 RAG 슬라이스에서 검색 쿼리 문자열 조립 시 그대로 사용한다.  
필드 변경 시 **반드시 이 문서 + RAG 슬라이스 계획 동시 갱신**.

---

## 계약면 (Contract Surface — 6곳, 전부 동기 필수)

| #   | 위치                | 심볼                                                                              |
| --- | ------------------- | --------------------------------------------------------------------------------- |
| 1   | 마이그레이션 SQL    | `<ts>-AddWeaknessFlags.ts` — `weakness_flags` 테이블, `UNIQUE(session_id, tag)`   |
| 2   | Python 데이터클래스 | `WeaknessFlag` (`worker_audio/rules.py`) — `tag`, `severity`, `evidence` 필드     |
| 3   | Python 규칙 함수    | `apply_rules(metrics: AudioMetrics) -> list[WeaknessFlag]` (`rules.py`)           |
| 4   | Python DB upsert    | `save_weakness_flags(config, session_id, flags)` (`db.py`)                        |
| 5   | NestJS 엔티티       | `WeaknessFlag` 엔티티 (`src/sessions/entities/weakness-flag.entity.ts`)           |
| 6   | NestJS 서비스       | `WeaknessFlagResponse` 인터페이스 + `toFlagResponse` 매핑 (`sessions.service.ts`) |

→ **바인딩 테스트**(D-10)로 Python `WeaknessFlag` 필드명 ↔ DB 컬럼 ↔ 엔티티 필드 집합 일치 강제.

---

## 변경/추가 파일 · 함수

### A. 스키마 (마이그레이션)

**1. 신규 `src/database/migrations/<ts>-AddWeaknessFlags.ts`**

`up()`:

```sql
CREATE TABLE weakness_flags (
  id            uuid        NOT NULL DEFAULT gen_random_uuid(),
  session_id    uuid        NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  tag           varchar(64) NOT NULL,
  severity      varchar(16) NOT NULL,
  evidence      jsonb       NOT NULL DEFAULT '{}',
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT weakness_flags_pkey PRIMARY KEY (id),
  CONSTRAINT weakness_flags_session_tag_uq UNIQUE (session_id, tag)
);
CREATE INDEX weakness_flags_session_id_idx ON weakness_flags (session_id);
```

`down()`: `DROP TABLE IF EXISTS weakness_flags;`

> ⚠️ `severity`에 CHECK 제약(`IN ('warning','critical')`)을 넣지 않는다. 후행 슬라이스에서 severity 체계 확장 시 마이그레이션 없이 가능하게. 계약은 Python + TypeScript 계층에서 타입으로 강제.

> 배포 순서 계약: 마이그레이션이 워커 배포보다 먼저 적용되어야 `save_weakness_flags` INSERT가 실패하지 않음.

---

### B. Python 워커 (`worker-audio/`)

**2. 신규 `worker_audio/rules.py`**

```python
WEAKNESS_RULES_VERSION = ANALYZER_VERSION  # config.py에서 import
```

- `Severity = Literal['warning', 'critical']`
- `@dataclass(frozen=True) WeaknessFlag`: `tag: str`, `severity: Severity`, `evidence: dict`
- `THRESHOLD_UNSTABLE_PITCH_WARNING = 50.0` (cents)
- `THRESHOLD_UNSTABLE_PITCH_CRITICAL = 150.0` (cents)
- `THRESHOLD_NARROW_RANGE_ST = 4.0` (semitones)
- `THRESHOLD_SHORT_SUSTAIN_WARNING = 1.0` (seconds)
- `THRESHOLD_SHORT_SUSTAIN_CRITICAL = 0.5` (seconds)
- `apply_rules(metrics: AudioMetrics) -> list[WeaknessFlag]`:
  - 전역 가드: `voiced_frame_count < MIN_VOICED_FRAMES * 2` → `[]`
  - 각 규칙 평가, `_make_evidence(metric, observed, threshold, comparator)` 헬퍼
  - 동일 tag에 warning·critical 양쪽 해당 시 critical만 포함(리스트 빌드 후 dedup)
  - 지표 `None` → 해당 규칙 스킵
  - `dynamic_range_st` 계산은 `processor.py`의 `dynamic_range_st(f0_min_hz, f0_max_hz)` 함수 재사용

**3. `worker_audio/processor.py` — 변경 최소**

- 변경 없음. `AudioMetrics` 반환은 그대로.  
  (`__main__.py`에서 `apply_rules`를 호출하므로 `processor.py` 오염 안 됨.)

**4. `worker_audio/db.py` — `save_weakness_flags` 추가**

```python
def save_weakness_flags(
    config: WorkerConfig,
    session_id: str,
    flags: list[WeaknessFlag],
    conn: psycopg.Connection,  # 기존 트랜잭션 conn을 받음
) -> None:
```

- 기존 `save_metrics`의 `conn.transaction()` 블록 **안**에서 호출 가능하도록 conn을 매개변수로 받는다.
- 플래그 없으면(빈 리스트) 이전 세션 플래그 **DELETE 후 종료**(재분석 시 폐기된 플래그 제거).
- 있으면: `DELETE FROM weakness_flags WHERE session_id = %s` 후 `INSERT` (upsert 대신 delete+insert — 규칙 수가 바뀌면 사라진 tag를 UNIQUE로 못 지우기 때문). 또는 `INSERT ... ON CONFLICT (session_id, tag) DO UPDATE SET severity=..., evidence=..., created_at=now()` 후 `DELETE WHERE session_id=%s AND tag NOT IN (...)`.
  - **채택: delete-then-insert 방식** — 단순하고 재처리 시 orphan tag 남지 않음.

> `save_metrics` 시그니처 변경: `conn` 노출이 필요하므로 `save_metrics`를 리팩터해 내부 `conn`을 받는 `_save_metrics_in_tx`와 외부 진입점으로 분리하거나, `save_metrics_and_flags` 단일 함수로 통합한다.  
> **채택: `save_metrics_and_flags(config, session_id, metrics, flags)` 통합 함수** — 단일 트랜잭션 보장이 명시적.

**5. `worker_audio/__main__.py` — `process_message` 수정**

```python
from .rules import apply_rules
from .db import save_metrics_and_flags  # save_metrics → save_metrics_and_flags

# process_message 내부:
metrics = analyze(config, object_key)
flags = apply_rules(metrics)
save_metrics_and_flags(config, session_id, metrics, flags)
```

로그에 `len(flags)` 추가: `"flags_count=%d"`.

---

### C. NestJS API (`src/`)

**6. 신규 `src/sessions/entities/weakness-flag.entity.ts`**

```typescript
@Entity({ name: 'weakness_flags' })
export class WeaknessFlag {
  @PrimaryGeneratedColumn('uuid', { name: 'id' })
  id!: string;

  @Column({ name: 'session_id', type: 'uuid' })
  sessionId!: string;

  @ManyToOne(() => Session, (session) => session.weaknessFlags, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'session_id' })
  session?: Session;

  @Column({ name: 'tag', length: 64, type: 'varchar' })
  tag!: string;

  @Column({ name: 'severity', length: 16, type: 'varchar' })
  severity!: string;

  @Column({ name: 'evidence', type: 'jsonb', default: {} })
  evidence!: Record<string, unknown>;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
```

**7. `src/sessions/entities/session.entity.ts` — 관계 추가**

`@OneToMany(() => WeaknessFlag, (flag) => flag.session)` 필드 `weaknessFlags?: WeaknessFlag[]` 추가.

**8. `src/sessions/sessions.service.ts` — 인터페이스 + 매핑 추가**

- `SessionMetricResponse`(현재 22번째 줄) — 변경 없음.
- 신규 `WeaknessFlagResponse` 인터페이스: `{ id, tag, severity, evidence, createdAt }`.
- `SessionResponse`에 `weaknessFlags: WeaknessFlagResponse[]` 필드 추가.
- `toSessionResponse`에서 `session.weaknessFlags ?? []`를 매핑.
- 신규 `toFlagResponse(flag: WeaknessFlag): WeaknessFlagResponse` 프라이빗 메서드.

**9. `src/sessions/sessions.module.ts` — `WeaknessFlag` 엔티티 등록**

`TypeOrmModule.forFeature([Session, SessionMetric, WeaknessFlag])`.

**10. `src/sessions/sessions.service.ts` — `getOwnedOrThrow` 쿼리 수정**

`relations: { metric: true, weaknessFlags: true }` 추가.

> 응답 포맷 `{code, message, data}` 유지(global interceptor/exception filter 불변).

---

### D. 테스트

**11. 신규 `worker-audio/tests/test_rules.py`** (TDD 핵심 — 합성 지표 입력 → 기대 flag)

```python
# 합성 지표 입력을 AudioMetrics로 직접 생성 (오디오 파일 불필요)
def make_metrics(**overrides) -> AudioMetrics: ...  # 기본값: 정상 범위

class RulesTest(unittest.TestCase):
    # 전역 가드
    def test_too_few_voiced_frames_returns_empty(self): ...  # voiced_frame_count=5 → []

    # unstable_pitch
    def test_stable_pitch_no_flag(self):          # stability=30.0 → no flag
    def test_unstable_pitch_warning(self):        # stability=60.0 → [unstable_pitch warning]
    def test_unstable_pitch_critical(self):       # stability=200.0 → [unstable_pitch critical] (not warning)

    # narrow_range
    def test_wide_range_no_flag(self):            # f0_min=220 f0_max=440 (12ST) → no flag
    def test_narrow_range_warning(self):          # f0_min=220 f0_max=262 (~3ST) → [narrow_range warning]
    def test_none_f0_no_narrow_range(self):       # f0_min=None → no flag

    # short_sustain
    def test_long_sustain_no_flag(self):          # sustain=2.0 → no flag
    def test_short_sustain_warning(self):         # sustain=0.8 → [short_sustain warning]
    def test_short_sustain_critical(self):        # sustain=0.4 → [short_sustain critical] (not warning)
    def test_none_sustain_no_flag(self):          # sustain=None → no flag

    # evidence 스키마
    def test_evidence_has_required_keys(self):    # flag.evidence keys ⊇ {metric,observed,threshold,comparator,analyzer_version}
    def test_evidence_analyzer_version_matches_const(self): ...

    # 복합
    def test_multiple_flags_on_degraded_metrics(self): # stability=60, sustain=0.8 → 2 flags
```

**12. 신규 계약 바인딩 테스트 (기존 `test_contract.py` 확장)**

- `WeaknessFlag` 필드명 집합 ↔ `save_weakness_flags` INSERT 컬럼 ↔ `weakness_flags` 테이블 컬럼 일치 단언.
- evidence 키 집합 ≥ `{metric, observed, threshold, comparator, analyzer_version}`.

**13. `worker-audio/tests/test_processor.py` — 회귀 보호**

- 기존 테스트 유지.
- 신규: `analyze_audio_bytes` 반환값이 `AudioMetrics`이고 `rules.apply_rules`에 통과 가능한지 타입 단언(실제 호출).

**14. `test/app.e2e-spec.ts` — `weaknessFlags` 노출 단언**

- 사인파 wav 업로드 → 워커 → `GET /sessions/:id` → `data.weaknessFlags` 배열 존재 단언.
- 사인파(안정) 세션: `pitch_stability_cents`·`longest_sustain_s`는 정상 범위지만, 단일 440Hz 순음은 `dynamic_range_st≈0`이므로 `narrow_range` warning 1건이 저장됨.
- 소유자 격리(404) 회귀 유지.
- 응답 포맷 `{code, message, data}` 계약 단언.

---

## 작업 순서 (TDD)

1. **마이그레이션** `<ts>-AddWeaknessFlags.ts` 작성 → `docker compose up -d` 후 `pnpm migration:run` 적용 확인.
2. **`rules.py` + `test_rules.py` 먼저 작성** — `AudioMetrics` 합성 인스턴스로 규칙 로직 TDD. pytest 초록 확인.
3. **`db.py` 확장** — `save_metrics_and_flags` 통합 함수(트랜잭션 내 delete+insert). `test_contract.py` 바인딩 단언 추가.
4. **`__main__.py` 수정** — `apply_rules` 호출 + `save_metrics_and_flags` 교체. `test_processor.py` 회귀 확인.
5. **NestJS 측** — `weakness-flag.entity.ts` + `Session` 관계 + `SessionsModule` 등록 + `sessions.service.ts` 인터페이스·매핑 + 쿼리 relations 확장. `pnpm typecheck` 통과.
6. **e2e** — `test/app.e2e-spec.ts` `weaknessFlags` 단언 추가. 인프라 기동 후 e2e 전부 실제 출력 확인.
7. **검증**: `typecheck && lint && npx jest && pytest && e2e` 전부 초록. 트리거 판정 불변(pyin-1 유지 확인).

---

## 리스크 / 완화

| 리스크                                                                                                | 심각도 | 완화                                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **단일 진실원 위반**: 규칙 로직이 API에도 복제될 가능성                                               | HIGH   | 엄격한 계약 — API는 저장된 값만 읽음. `toFlagResponse`는 매핑만, 계산 없음. 코드리뷰 체크리스트 추가.                                                       |
| **재분석 시 유령 플래그**: 임계값 변경 후 재분석 없이 옛 플래그 잔존                                  | HIGH   | `save_weakness_flags` 시작 시 `DELETE WHERE session_id=%s` 후 재삽입 → orphan 자동 제거. `ANALYZER_VERSION` 상향 시 반드시 재분석 권장 운영 문서화.         |
| **임계값 1차값 오염**: 실제 가창에 맞지 않아 false positive/negative 과다                             | HIGH   | 1차값은 합성 신호 근거로 설정(계획서 §규칙 정의), 실제 업로드 테스트 후 보정. 보정 시 `ANALYZER_VERSION` 상향(`pyin-2`) → 이전 플래그와 SQL로 분리 가능.    |
| **None 지표에서 규칙 평가**: voiced 부족 세션에 false flag                                            | HIGH   | 전역 가드(`voiced_frame_count < 6`) + 개별 규칙 `None` 스킵. `test_rules.py`의 None·무음 케이스로 강제.                                                     |
| **`high_range_regression` 범위 오해**: 구현 에이전트가 이 슬라이스에 다중 세션 규칙 추가 시도         | MED    | 이 문서에 명시(범위 밖). `__main__.py`에 `userId` 전달 없음 → 기술적으로 막힘. 후행 슬라이스에서 설계.                                                      |
| **트랜잭션 분리 실수**: `save_metrics`와 `save_weakness_flags`가 별도 트랜잭션이 됨                   | MED    | `save_metrics_and_flags` 단일 함수로 통합(§변경/추가 파일 B-4). 인수 코드 리뷰 체크.                                                                        |
| **`Session` 엔티티 relations 쿼리 성능**: `weaknessFlags` lazy/eager 설정 실수 → N+1 또는 과도한 JOIN | LOW    | `relations: { metric: true, weaknessFlags: true }` — 단일 쿼리 eager load. 플래그는 세션당 소수(<10) → 현 규모 수용.                                        |
| **severity 체계 드리프트**: 레벨 추가 시 기존 클라이언트 파싱 깨짐                                    | LOW    | CHECK 제약 의도적으로 미적용(§마이그레이션 주석). TypeScript `type Severity = 'warning' \| 'critical'` 타입으로 API 계약 명시. 변경 시 API versioning 검토. |

---

## 검증 방법

- **합성 지표 단위 테스트(D-11 `test_rules.py`)**: `AudioMetrics` 직접 생성 → `apply_rules` → tag/severity/evidence 수치 단언. 전부 초록.
- **바인딩 테스트(D-12)**: Python 필드명 ↔ DB 컬럼 ↔ 엔티티 필드 집합 일치.
- **재분석 멱등 테스트**: 동일 세션 `save_metrics_and_flags` 두 번 호출 → `weakness_flags` 행 수 불변 + 값 갱신 단언.
- **e2e(D-14)**: 사인파 wav 업로드 → 워커 → `GET /sessions/:id` → `data.weaknessFlags` 배열 존재 및 `narrow_range` warning 1건(단일 순음은 `dynamic_range_st≈0`) + 응답 포맷 `{code,message,data}` + 소유자 격리 404 회귀.
- **typecheck**: `pnpm typecheck` 통과(`any` 없음, `WeaknessFlagResponse` 타입 완결).
- 전부 실제 실행 출력 첨부 후 "통과" 선언.

---

## Acceptance Criteria (testable)

- [ ] **규칙 위치**: `GET /sessions/:id` 응답의 `weaknessFlags`는 DB 조회값. API 코드에 임계값 상수 없음.
- [ ] **단위 테스트**: `test_rules.py` 전체 케이스(안정/불안정, 범위, 지속, None, 가드) 통과.
- [ ] **evidence 계약**: 모든 플래그의 evidence에 `{metric, observed, threshold, comparator, analyzer_version}` 필드 존재.
- [ ] **멱등 재분석**: 동일 session_id로 `save_metrics_and_flags` 두 번 → 중복/유령 플래그 없음.
- [ ] **None 안전**: `voiced_frame_count=5` 또는 지표 `None` 입력 → 플래그 없음, 예외 없음.
- [ ] **e2e 배열 존재**: `GET /sessions/:id` 응답 `data.weaknessFlags` 배열 타입.
- [ ] **e2e 사인파 = narrow_range**: 440Hz 3초 사인파 세션 → `weaknessFlags` 배열에 `narrow_range` warning 1건.
- [ ] **소유자 격리 회귀**: 다른 userId로 조회 → 404.
- [ ] **트랜잭션 원자성**: `save_metrics_and_flags` 중 오류 시 지표·플래그 양쪽 롤백(단위 테스트로 트랜잭션 경계 확인).
- [ ] **`typecheck && lint && jest && pytest && e2e` 전부 초록**.

---

## ADR (이 슬라이스)

- **Decision**: Python 워커가 pYIN 지표 산출 직후 단일 세션 임계값 규칙을 적용(`rules.py::apply_rules`)하고, `session_metrics` 저장과 동일 트랜잭션에서 `weakness_flags`를 delete-then-insert한다. 다중 세션 회귀 규칙(`high_range_regression`)은 이 슬라이스 범위 밖.
- **Drivers**: 단일 진실원(계산 중복 금지), 원자 트랜잭션(지표-플래그 불일치 방지), 멱등 재처리(orphan flag 제거), None 가드(false positive 금지).
- **Alternatives considered**:
  - Option B(API read-time 파생): 재계산·로직 누출·집계 불가 → 비채택.
  - Option C(별도 워커 패스): 운영 복잡도 과다 → 비채택.
  - UNIQUE + upsert(delete 없이): 삭제된 tag orphan 잔존 → delete-then-insert 채택.
  - `high_range_regression` 이 슬라이스 포함: userId 전달 부재 + 복잡도 과다 → 후행 결정.
- **Why chosen**: 워커가 이미 지표 데이터를 메모리에 갖고 있고, 단일 함수(`save_metrics_and_flags`)가 트랜잭션을 명시적으로 소유해 원자성을 보장하며, delete-then-insert가 재분석 시 orphan을 자동 제거한다.
- **Consequences**: `db.py` 시그니처 변경(`save_metrics` → `save_metrics_and_flags`), `rules.py` 신규 모듈, `weakness_flags` 테이블 추가, NestJS 엔티티·서비스·모듈 확장, `Session` 엔티티 relations 쿼리 확장.
- **Thresholds (pyin-1)**: unstable_pitch 50/150 cents, narrow_range 4.0 ST, short_sustain 1.0/0.5 s. 보정 시 `ANALYZER_VERSION` 상향 필수.
- **Follow-ups**: `high_range_regression` 다중 세션 회귀 규칙(week3 또는 별도 슬라이스), `/trends?metric=` 추세 차트(후속 슬라이스), RAG 슬라이스에서 `weakness_flags.tag` → 검색 쿼리 조립(week3-rag-feedback-slice.md), `analyzer_version` 변경 시 플래그 자동 무효화/재분석 트리거 운영 자동화.

---

## Consensus Trail

- **Planner v1(본 문서)**: Option A(워커 원자 트랜잭션) 채택, 3개 단일 세션 규칙(unstable_pitch/narrow_range/short_sustain), `high_range_regression` 명시적 범위 밖, delete-then-insert 멱등, evidence jsonb 계약 정의, 최대 리스크 8개 식별.
