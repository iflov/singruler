# Plan — Week2 Slice: pYIN 실 오디오 지표 + 추세 노출 + 합성 신호 교체 트리거 측정

> Status: **DRAFT (pending approval)** — ralplan consensus(Planner→Architect→Critic) 반영본. 실행 승인 전까지 코드 변경 없음.
> Scope: ROADMAP Week 2 의 "진짜 오디오 지표" 항목(피치 차트·관측성은 후속 슬라이스). ADR-004 정본.
> 선행: Week1 Slice 2(업로드→큐→워커 스텁) 완료(commit `72e44b5` 까지). 워커는 현재 `duration_s·voiced_ratio`만 추출.

## 목표 한 줄

Python 워커가 **16kHz로 정규화한 신호에 librosa pYIN을 적용**해 `pitch_stability_cents · f0_min_hz · f0_max_hz · longest_sustain_s` 를 산출·저장(+ `dynamic_range_st`는 Postgres generated column으로 파생)하고, 모든 행에 `analyzer_version`을 스탬프한다. `GET /sessions/:id`가 이 지표들을 반환한다. **피치 추출은 `PitchExtractor` 포트 뒤**(ADR-004 교체 대비)에 두고, **합성 신호 + 섭동(perturbation) 단위 테스트**로 교체 트리거 1(재현성)·2(정확도)를 **수치 임계로** 자동 측정한다.

## RALPLAN-DR Summary

### Principles

1. **측정 후 결정**(ADR-004): pYIN 유지/교체는 감이 아니라 합성·섭동 테스트 수치로 판단 → 트리거를 코드화.
2. **측정 일관성 최우선**(north star): 절대 정확도보다 동일 가창의 시계열이 흔들리지 않는 것이 가치. 그래서 **(a) 입력 sample rate 정규화**, **(b) 정의 변경 추적용 버전 스탬프**가 지표 자체보다 먼저다.
3. 추상화 뒤로: `PitchExtractor` 포트(pYIN impl) — CREPE 교체 시 impl만 교체.
4. 스키마 계약 = 마이그레이션이 소스 오브 트루스. **계약면은 6곳**(아래 §계약면) + 바인딩 테스트로 드리프트 차단.
5. 최소 변경·하위호환: 기존 `duration_s·voiced_ratio` 유지, 신규 컬럼 nullable 추가. 파생 가능한 값은 저장하지 않는다(단일 진실원).

### Decision Drivers (top 3)

1. **교체 트리거의 객관화**: ADR-004 트리거 1·2를 **의미 있는** 자동 테스트로 = 이번 슬라이스의 핵심 산출물. (단순 동일바이트 N회는 결정적 pYIN에선 분산≡0 → 무의미. §교체트리거 참조.)
2. **시계열 무결성**: 임계값이 1차값이고 후속 보정이 예정 → 버전 스탬프 없으면 보정 전후 정의가 트렌드에 섞임(트렌드 제품이 못 견디는 단 하나).
3. **언어 간 계약 커플링**: 컬럼 추가가 Node 6곳 + Python 2곳을 동시에 건드림 → 계약 동기화가 최대 리스크.

### Viable Options

**O-추출 A — `librosa.pyin` + `PitchExtractor` 포트(채택)**: ADR-004 정본. 가벼움·빠른 기동.

- pros: ADR 정합, Spot 재기동 유리(워커는 long-lived 루프라 import/JIT 1회). cons: 잡음·고음 경계 정확도 한계 → 트리거로 가드.

**O-추출 B — torchcrepe 선도입(비채택)**: 정확도↑이나 ADR-004 트리거 충족 전 도입은 결정 위반. 트리거 측정 후 재론.

**O-파생값 — `dynamic_range_st` 저장 방식**:

- (A, 채택) **Postgres generated column** `GENERATED ALWAYS AS (...) STORED`: 단일 진실원 + SQL 집계 가능(AGENTS.md §5 "가장 안정적 세션"=SQL 레인). 수식 변경 시 컬럼 재정의로 일괄 반영, 워커 백필 불필요.
- (B, 폴백) 미저장 + `toMetricResponse`에서 read-time 계산: SQL 집계 불가. generated-column 식이 NULL/캐스팅 문제로 막히면 폴백.
- (C, 비채택) 워커가 계산해 저장: f0_min/max의 중복 진실원 → 수식 변경 시 전 행 백필 부채.

**O-스키마 — 컬럼 추가 vs EAV**: 컬럼 추가(채택, 1:1 구조·인덱스 재사용) / EAV(비채택, 과설계).

**선택: 추출 A + 파생값 A(generated column) + 스키마 컬럼추가.**

---

## 분석 런타임 상수 (이 슬라이스에서 고정 — ADR-004 보강 대상)

- **CANONICAL_SR = 16000 Hz, mono**. 모든 업로드는 pYIN 전에 이 rate/채널로 **리샘플**(워커 내부). 코인노래방 업로드는 44.1k/48k 혼재 → 정규화 없으면 `hop_s`·cents-per-frame 임계가 sr에 따라 흔들려 **같은 가창의 트렌드가 입력 포맷만으로 이동**(north star 위배).
- **프레임/홉은 시간 단위로 정의**: `HOP_MS = 16ms`, `FRAME_MS = 128ms` → 16k에서 `hop=256, frame=2048` 샘플로 환산. (sr이 바뀌어도 시간 의미 불변.)
- **fmin = 65Hz(≈C2), fmax = 1047Hz(≈C6)**.
- **ANALYZER_VERSION = "pyin-1"** (문자열). pYIN 파라미터·지표 수식·임계값 중 하나라도 바뀌면 **버전 문자열을 올린다**(예 `pyin-2`). 모든 `session_metrics` 행에 스탬프 → 보정 전후 세그먼트를 SQL로 분리 가능.

## 지표 정의 (이 슬라이스에서 확정 — 구현·테스트 계약)

입력: 정규화 후 pYIN → `f0[]`(Hz, unvoiced=NaN), `voiced_flag[]`, `hop_s=HOP_MS/1000`. **NaN 전파 방지: 모든 통계는 `np.nan*`(nanpercentile/nanstd) 또는 명시적 voiced 마스킹** 사용.

- **f0_min_hz / f0_max_hz**: voiced f0의 robust 최소/최대 = **`np.nanpercentile` 5/95**(고립 outlier 완화). voiced 프레임 < 최소개수면 `None`.
  - ⚠️ 한계: pYIN 옥타브 오류는 **프레이즈 단위 systematic**일 수 있어 백분위로 안 걸러짐 → §리스크 watch-item(MED-5). 이번 슬라이스는 `voiced_frame_count`도 함께 저장해 후속 진단 가능하게 한다.
- **pitch_stability_cents**: voiced 인접 프레임 간 cents 변화량의 표준편차. `cents=1200·log2(f0[i]/f0[i-1])`, 무음/대도약(>±700cents=의도된 멜로디 이동) 제외 후 `nanstd`. **작을수록 프레임 간 흔들림 작음.**
  - 📌 의미 주의: ~16ms hop에서 이 값은 **비브라토(≈6Hz)를 포함한 frame-to-frame jitter**다. "발성 결함 점수"가 아니라 "프레임 간 피치 지터(비브라토 포함)"로 문서화/네이밍. weakness 해석은 후속(RAG) 슬라이스에서 신중히.
- **longest_sustain_s**: 연속 voiced & `|cents 변화|<±50cents` 인 최장 구간 길이 = `run_length × hop_s`. 롱톤 지속력.
- **dynamic_range_st** _(저장 안 함 — generated column)_: `12·log2(f0_max_hz/f0_min_hz)` semitone. f0_min/max에서 DB가 파생.
- **voiced_frame_count**(신규 저장): voiced 프레임 수(품질/신뢰도 진단용).
- 기존 **duration_s / voiced_ratio**: 유지. ⚠️ `voiced_ratio`는 현재 **RMS 기반**이고 pYIN `voiced_flag`와 정의가 다름 → 한 레코드에 두 voiced 정의 공존. 이번엔 RMS 유지하되 **불일치를 명시**하고 pYIN 기반 정합은 후속(Follow-ups).
- 임계값(±700/±50cents, 5/95 백분위, voiced 최소개수)은 **1차값** → 합성·섭동 테스트로 보정하고 근거를 결과 보고에 첨부. **보정 시 `ANALYZER_VERSION` 동반 상향.**

---

## 계약면 (Contract Surface — 6곳, 전부 동기 필수)

한 지표 컬럼당 동기화 지점:

1. 마이그레이션 SQL — 신규 `AddPitchMetrics`
2. 엔티티 — `src/sessions/entities/session-metric.entity.ts`
3. 응답 인터페이스 — `SessionMetricResponse` (`src/sessions/sessions.service.ts:22`)
4. 응답 매핑 — `toMetricResponse` (`src/sessions/sessions.service.ts:133`)
5. Python 데이터클래스 — `AudioMetrics` (`worker_audio/processor.py:13`)
6. Python INSERT 컬럼 — `worker_audio/db.py` (`ON CONFLICT (session_id)` upsert 경로 포함)

→ **바인딩 테스트**(아래 D-11)로 Python 필드명 ↔ 엔티티 컬럼 ↔ 응답 필드 일치를 강제. e2e의 "필드 존재" 단언만으로는 silent NULL/누락이 통과하므로 불충분.

## 변경/추가 파일 · 함수

### A. 스키마 (마이그레이션 — Node 소스 오브 트루스)

1. **신규 `src/database/migrations/<ts>-AddPitchMetrics.ts`**
   - `up()`: `ALTER TABLE session_metrics ADD COLUMN`:
     - 저장 컬럼(전부 NULL 허용): `pitch_stability_cents double precision`, `f0_min_hz double precision`, `f0_max_hz double precision`, `longest_sustain_s double precision`, `voiced_frame_count integer`, **`analyzer_version varchar(16)`**.
     - **generated column**: `dynamic_range_st double precision GENERATED ALWAYS AS ( 12 * log(2.0, (f0_max_hz / NULLIF(f0_min_hz,0))::numeric )::double precision ) STORED`. (NULL/0 방어; 식이 막히면 O-파생값 B 폴백 — 본 컬럼 미생성 + API read-time 계산.)
   - `down()`: 역순 `DROP COLUMN`. (InitSessions 불변 — 추가 마이그레이션으로 전진.)
   - **배포 순서 계약**: 마이그레이션이 **워커 배포보다 먼저** 적용되어야 신규 컬럼 INSERT가 실패하지 않음 → 문서/CD에 명시.

### B. NestJS API (`src/`)

2. **`src/sessions/entities/session-metric.entity.ts`** — 저장 6컬럼 + 파생 `dynamic_range_st`(읽기 전용, `{ insert:false, update:false }`) 매핑(nullable, snake_case↔camelCase).
3. **`src/sessions/sessions.service.ts`** — `SessionMetricResponse`(계약면 3)에 신규 필드, `toMetricResponse`(계약면 4)에 매핑 추가. (generated column이면 DB에서 읽고, 폴백 시 여기서 `dynamicRangeSt` 계산.)
4. **`src/sessions/sessions.controller.ts`** — `GET /:id` 응답 `metric` 직렬화 확장. 소유자 검증 불변. 응답 포맷 `{code,message,data}` 유지.

### C. Python 워커 (`worker-audio/`)

5. **신규 `worker_audio/pitch.py`** — `PitchExtractor` 포트 + `PyinPitchExtractor`.
   - `extract(samples, sample_rate) -> PitchResult(f0_hz, voiced_flag, hop_s)`: **CANONICAL_SR로 리샘플(mono)** → `librosa.pyin(frame_length, hop_length=시간기반 환산, fmin, fmax)`.
   - 추상화 경계: processor는 포트만 의존(ADR-004 교체 시 여기만 교체).
6. **`worker_audio/processor.py`** — `AudioMetrics`에 5필드(+`voiced_frame_count`, `analyzer_version`) 추가. PitchExtractor 호출 → 순수함수 헬퍼로 산출:
   - `_robust_minmax`(nanpercentile 5/95), `_pitch_stability_cents`(대도약 제외 nanstd), `_longest_sustain_s`(run-length×hop_s). voiced 프레임 부족/무음 → 해당 지표 `None`(예외 없음). `analyzer_version=ANALYZER_VERSION` 상수.
7. **`worker_audio/db.py`** — INSERT/upsert에 신규 컬럼(snake_case). `None`→SQL NULL. `dynamic_range_st`는 **INSERT 안 함**(generated). `ON CONFLICT (session_id) DO UPDATE`로 재분석 시 신규 컬럼 덮어쓰기.
8. **`worker_audio/config.py`** — `CANONICAL_SR/HOP_MS/FRAME_MS/FMIN/FMAX/ANALYZER_VERSION` 상수 노출(테스트·processor 공유).
9. **`worker-audio/requirements.txt`** — `librosa>=0.10,<1.0` 추가(numpy/soundfile 기존, pytest 기존).

### D. 테스트 (합성 + 섭동 = 교체 트리거 측정)

10. **신규 `worker-audio/tests/test_pitch.py`** — 고정 입력 → **수치 임계 단언**:
    - **사인파 440Hz 3s**: `|median(f0)-440| ≤ 5Hz`, `pitch_stability_cents ≤ 5`, `longest_sustain_s ∈ [2.9, 3.0]`, `dynamic_range_st ≤ 1`(파생식 직접 검증 시).
    - **글리산도 220→440Hz 3s**: `f0_min_hz ∈ [215,235]`, `f0_max_hz ∈ [420,460]`, `dynamic_range_st ∈ [10.5, 13.0]`. (5/95 트림 시 1옥타브 sweep은 12ST가 아니라 ≈10.7ST로 줄어듦 — 하한을 10.5로. 글리산도가 linear-in-Hz냐 linear-in-cents냐에 따라 정확값이 ~10.7/~10.8로 갈리므로 단언 작성 전 렌더 방식 확정.)
    - ⚠️ `dynamic_range_st` 수식은 **마이그레이션 SQL(generated)과 test_pitch 단언 두 곳**에 존재 → 미니 계약면. 동기 유지(수식 변경 시 양쪽 + `ANALYZER_VERSION`).
    - **트리거2(정확도)**: 위 두 케이스가 곧 합성 신호 정확도 측정.
    - **트리거1(재현성) = 섭동 불변성**(동일바이트 N회 아님): 사인파에 ① gain ±6dB, ② ≤5ms 앞단 trim, ③ -40dB 화이트노이즈, ④ wav re-encode 적용 → 각 지표가 **명시 허용오차 내**(예 `pitch_stability_cents` Δ≤3, `f0_min/max` Δ≤10Hz, `dynamic_range_st` Δ≤1.0). 동일바이트 N회는 **회귀 가드로만**(트리거 아님) 별도 표기.
    - **sr 불변성**: 같은 신호를 44.1k vs 48k로 렌더 → 지표 Δ가 위 섭동 허용오차 내(정규화 검증).
    - **NaN 혼합**: 글리산도+무음 혼합 입력 → 예외 없이 voiced 구간만 반영, 무음 비중 큰 짧은 입력은 `None`.
11. **신규 계약 바인딩 테스트** — `AudioMetrics` 필드 ↔ `db.py` INSERT 컬럼 ↔ 엔티티/응답 필드명 집합 일치 단언(드리프트 시 빨강).
12. **`worker-audio/tests/test_processor.py`** — 신규 필드 회귀 + 재분석 upsert 시 신규 컬럼 덮어쓰기 단언.
13. **`test/app.e2e-spec.ts`** — `GET /:id` `metric`에 신규 지표 **값·범위** 단언(존재만 아님) + `analyzer_version='pyin-1'` + `dynamicRangeSt` 파생 확인. 소유자 격리(404) 회귀 유지.

---

## 작업 순서 (TDD)

1. `config.py` 상수 + `pitch.py` PitchExtractor 포트(리샘플 포함) + pYIN impl.
2. `test_pitch.py` **먼저 작성**(수치 임계·섭동·sr불변·NaN혼합 명시) → impl 보정.
3. processor 5지표(+count/version) + 방어로직, `db.py` upsert 컬럼 확장, 계약 바인딩 테스트.
4. `AddPitchMetrics` 마이그레이션(저장 컬럼 + generated + analyzer_version) + 엔티티 + service(인터페이스·매핑) + controller.
5. e2e 값·범위 단언 + analyzer_version + 소유자 격리 회귀.
6. 검증: `typecheck && lint && npx jest`(unit) + `pytest`(worker) + 인프라 기동 e2e — 전부 실제 출력 확인.
7. 합성·섭동 측정 수치(정확도·불변성 오차) 표로 정리 → **교체 트리거 판정**(pYIN 유지/CREPE 전환) 결과 보고에 첨부. 임계 보정했으면 `ANALYZER_VERSION` 상향 기록.

## 리스크 / 완화

- **계약 드리프트(6곳+테스트)**: 바인딩 테스트(D-11)로 강제, e2e가 실제 워커로 값 검증. 단순 존재 단언 금지.
- **sample rate 의존(HIGH)**: CANONICAL_SR 리샘플 + 시간기반 hop/frame + 44.1k/48k 불변성 테스트로 차단.
- **정의 드리프트(HIGH)**: `analyzer_version` 스탬프로 보정 전후 세그먼트 분리. 비용 ≈0(지금), 후속 백필 불가 → 지금 도입.
- **재현성 트리거 무의미화(MED)**: 결정적 pYIN의 동일바이트 N회는 트리거 아님 → 섭동 불변성으로 대체.
- **pYIN 옥타브/경계 정확도(watch, MED-5)**: 5/95 백분위 + `voiced_frame_count` 저장. 섭동 테스트가 허용오차 내면 median/octave-unwrap은 후속; 벗어나면 이 슬라이스로 끌어올림.
- **NaN 전파**: `nanpercentile/nanstd`/마스킹 + 글리산도+무음 혼합 테스트.
- **배포 순서**: 마이그레이션 → 워커 배포 순서 보장(미적용 환경서 신규 컬럼 INSERT 실패 방지).
- **이중 voiced 정의(LOW)**: 불일치 명시 + pYIN 기반 정합 후속.
- **librosa 무게**: 워커 long-lived 루프라 import/JIT 1회(프로덕션 영향 미미). e2e는 spawn이라 CI당 비용 — 수용.

## 검증 방법

- **합성 신호**(ADR-004): 사인파/글리산도 고정 입력 → §D-10 수치 임계 내. 표로 첨부.
- **섭동 불변성**: gain/trim/noise/re-encode·44.1k/48k → 지표 Δ가 허용오차 내. = 트리거1 실측.
- **e2e**: 사인파 wav 업로드 → 워커 → `GET /:id` `metric` 값·범위 + `analyzer_version` + 파생 `dynamicRangeSt`, 소유자 격리 404, 응답 포맷 `{code,message,data}`.
- **회귀**: duration_s/voiced_ratio·소유자 격리·재분석 upsert 덮어쓰기.
- 전부 실제 실행 출력 첨부 후 "통과" 선언 + 교체 트리거 판정.

## Acceptance Criteria (testable)

- [ ] 정규화: 44.1k/48k 동일 신호의 4지표 Δ ≤ 섭동 허용오차.
- [ ] 정확도(트리거2): 사인파 `|med f0-440|≤5Hz`·`stability≤5`·`sustain∈[2.9,3.0]`; 글리산도 `range_st∈[10.5,13]`.
- [ ] 재현성(트리거1): gain/trim/noise/re-encode 각각 명시 Δ 이내.
- [ ] NaN: 글리산도+무음 혼합 예외 없음, 짧은 무음 → `None`.
- [ ] 계약: 바인딩 테스트 통과(6곳 일치), e2e 값 단언 통과.
- [ ] 버전: 모든 행 `analyzer_version='pyin-1'`.
- [ ] 회귀: 기존 e2e/유닛 + 재분석 upsert 덮어쓰기 통과.
- [ ] `typecheck && lint && jest && pytest && e2e` 전부 초록 + 트리거 판정표 첨부.

## ADR (이 슬라이스)

- **Decision**: 16k 정규화 후 pYIN(`PitchExtractor` 포트)로 4개 저장 지표 + `voiced_frame_count` + `analyzer_version` 산출, `dynamic_range_st`는 Postgres generated column 파생. 합성 + 섭동 단위 테스트로 ADR-004 교체 트리거 1·2를 수치 임계로 자동 측정.
- **Drivers**: ADR-004 정합, 측정 일관성(north star) — sr 정규화·버전 스탬프가 지표보다 선행, 트리거의 의미 있는 실측.
- **Alternatives considered**: torchcrepe 선도입(트리거 전 위반), `dynamic_range_st` 워커 저장(중복 진실원·백필 부채), EAV 스키마(과설계), 동일바이트 재현성(결정적 pYIN에 무의미) — 모두 비채택.
- **Why chosen**: 슬라이스 폭을 유지하면서 일관성 구멍(sr·버전·트리거 무의미)을 모두 닫고, 단일 진실원과 SQL 집계를 동시에 만족(generated column).
- **Consequences**: librosa 의존 추가, 컬럼 7개(저장 6+파생 1) 증가, 계약면 6곳 동기 필요, 배포 순서 제약(마이그레이션→워커).
- **Follow-ups**: weakness_flags 규칙+임계 보정(`analyzer_version` 상향 동반), Next.js 추세 차트(Recharts)·세션 목록, Prometheus/Grafana/Loki 관측성, `voiced_ratio`를 pYIN `voiced_flag` 기반으로 정합, octave-unwrap/신뢰도(MED-5) 필요 시 도입, `XAUTOCLAIM` 재시도/DLQ(Week1 잔여), `apps/` 모노레포 이전.

---

## Consensus Trail

- **Planner v1**: 5지표 저장 + 합성 테스트 초안.
- **Architect**: sr 정규화 부재(HIGH), 버전 스탬프 부재(HIGH), 동일바이트 재현성 tautology(MED), dynamic_range 중복 저장(MED), 옥타브 systematic(MED), 이중 voiced/비브라토(LOW), NaN 전파(LOW), 계약면 4→6 지적.
- **Critic**: VERDICT **ITERATE** — 블로커 #1 sr정규화·#2 섭동 재현성·#3 analyzer_version·#4 수치 임계·#5 계약면6+바인딩테스트, 경량 #6 generated column·#7 NaN·#8 이중 voiced/네이밍 + 갭(배포순서, upsert 테스트).
- **Planner v2 (본 문서)**: 위 블로커·경량·갭 전부 반영. → 재검토 대기.
