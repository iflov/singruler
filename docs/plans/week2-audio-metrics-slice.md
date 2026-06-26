# Plan — Week2 Slice: pYIN 실 오디오 지표 + 추세 노출 + 합성 신호 교체 트리거 측정

> Status: **DRAFT (pending approval)** — 구현 전 `/ralplan`로 합의 리뷰 또는 바로 승인.
> Scope: ROADMAP Week 2 의 "진짜 오디오 지표" 항목(피치 차트·관측성은 후속 슬라이스). ADR-004 정본.
> 선행: Week1 Slice 2(업로드→큐→워커 스텁) 완료(commit `4db39e7` 까지). 워커는 현재 `duration_s·voiced_ratio`만 추출.

## 목표 한 줄

Python 워커가 **librosa pYIN으로 f0를 추출**해 `pitch_stability_cents · f0_min_hz · f0_max_hz · dynamic_range_st · longest_sustain_s` 를 산출·저장하고, `GET /sessions/:id` 가 이 지표들을 반환한다. **피치 추출은 인터페이스 뒤**(ADR-004 교체 트리거 대비)에 두고, **합성 신호(사인파·글리산도) 고정 입력 단위 테스트**로 재현성·정확도(교체 트리거 1·2)를 자동 측정한다.

## RALPLAN-DR Summary

### Principles

1. **측정 후 결정**(ADR-004): pYIN 유지 여부는 감이 아니라 합성 신호 테스트 수치로 판단 → 교체 트리거를 코드화.
2. 추세 분석이 목적 → **절대 정확도보다 측정 일관성**. 단위는 cents/semitone(로그 스케일)로 표현해 음역 무관 비교.
3. 추상화 뒤로: `PitchExtractor` 포트(pYIN impl) — CREPE 교체 시 impl만 교체.
4. 스키마 계약 유지: `session_metrics` 컬럼 추가는 **마이그레이션이 소스 오브 트루스**, snake_case ↔ 엔티티 명시 매핑(Node)·컬럼 상수(Python) 양쪽 동기.
5. 최소 변경·하위호환: 기존 `duration_s·voiced_ratio` 유지, 신규 컬럼은 nullable 추가(기존 행/실패 케이스 보호).

### Decision Drivers (top 3)

1. **교체 트리거의 객관화**: ADR-004 §22 트리거 1(재현성)·2(합성 신호 정확도)를 자동 테스트로 = 이번 슬라이스의 핵심 산출물.
2. **언어 간 스키마 커플링**: 컬럼 추가는 Node 마이그레이션 + Python INSERT 양쪽을 동시에 건드림 → 계약 동기화가 리스크.
3. **지표 정의의 모호성**: pitch_stability/dynamic_range/longest_sustain은 정의가 여러 갈래 → 본 문서에서 **수식 확정** 후 구현.

### Viable Options

**O-추출 A — librosa.pyin + `PitchExtractor` 포트(권장)**: ADR-004 정본. 가벼움·빠른 기동.

- pros: ADR 정합, Spot 재기동 유리, 의존성 가벼움. cons: 잡음·고음 경계 정확도 한계(트리거로 가드).

**O-추출 B — torchcrepe 선도입**: 정확도↑.

- cons: torch 무거움·콜드스타트 느림 → ADR-004 트리거 충족 전 도입은 결정 위반. **비채택(트리거 측정 후 재론)**.

**O-스키마 A — `session_metrics` 컬럼 추가(권장, 1:1 유지)**: 단순·조회 한 방.

- pros: 기존 1:1 구조·인덱스 재사용. cons: 지표 늘면 컬럼 증가(현 5개면 수용).

**O-스키마 B — `metric_key/value` EAV 테이블**: 유연.

- cons: 조회·타입·계약 복잡, 현 단계 과설계. **비채택**.

**선택: 추출 A + 스키마 A.**

---

## 지표 정의 (이 슬라이스에서 확정 — 구현·테스트의 계약)

입력: pYIN → `f0[]`(Hz, voiced 프레임만), `voiced_flag[]`, `hop` (예: `frame_length=2048, hop_length=256`, `fmin=C2≈65Hz, fmax=C6≈1047Hz`).

- **f0_min_hz / f0_max_hz**: voiced f0의 robust 최소/최대 = **5번째/95번째 백분위수**(옥타브 오검출 outlier 완화). voiced 프레임 없으면 `null`.
- **pitch_stability_cents**: voiced 구간 **인접 프레임 간 cents 변화량의 표준편차**. `cents = 1200·log2(f0[i]/f0[i-1])`, 무음/대도약(>±700cents=한 음 이상 점프, 의도된 멜로디 이동) 구간 제외 후 std. **작을수록 안정**. (정상→음정 흔들림/벤딩 정도)
- **dynamic_range_st**: 음역폭 = `12·log2(f0_max_hz / f0_min_hz)` (semitone). 표현 음역의 넓이.
- **longest_sustain_s**: **연속 voiced & cents 변화 < 임계(예 ±50cents)** 인 가장 긴 구간 길이(초). 롱톤 지속력.
- 기존 **duration_s / voiced_ratio**: 유지(voiced_ratio는 pYIN `voiced_flag` 기반으로 재정의 가능하나 이번엔 RMS 유지 + 후속 정합).

> 임계값(±700/±50cents, 백분위 5/95)은 **1차값**. 합성 신호 테스트로 보정하고 근거를 결과 보고에 첨부(AGENTS.md §7).

---

## 변경/추가 파일 · 함수

### A. 스키마 (마이그레이션 — Node 소스 오브 트루스)

1. **신규 `src/database/migrations/<ts>-AddPitchMetrics.ts`**
   - `up()`: `ALTER TABLE session_metrics ADD COLUMN` ×5 (전부 `double precision NULL`):
     `pitch_stability_cents`, `f0_min_hz`, `f0_max_hz`, `dynamic_range_st`, `longest_sustain_s`.
   - `down()`: 역순 `DROP COLUMN`. (기존 InitSessions 불변 — 추가 마이그레이션으로 전진.)

### B. NestJS API (`src/`)

2. **`src/sessions/entities/session-metric.entity.ts`** — 5개 컬럼 매핑 추가(snake_case ↔ camelCase, nullable).
3. **`src/sessions/sessions.service.ts` / `sessions.controller.ts`** — `GET /:id` 응답 `metric`에 신규 필드 포함(직렬화). 소유자 검증 불변.
4. **`test/app.e2e-spec.ts`** — `metric`에 신규 지표 존재 단언(사인파 wav 기준 기대 범위; 아래 검증).

### C. Python 워커 (`worker-audio/`)

5. **신규 `worker_audio/pitch.py`** — `PitchExtractor` 포트 + `PyinPitchExtractor`.
   - `extract(samples, sample_rate) -> PitchResult(f0_hz, voiced_flag, hop_s)` = `librosa.pyin(...)`.
   - 추상화 경계: processor는 포트만 의존(ADR-004 교체 시 여기만 교체).
6. **`worker_audio/processor.py`** — `AudioMetrics` 에 5개 필드 추가, `analyze_audio_bytes`에서 PitchExtractor 호출 → 위 §지표정의 수식으로 산출. voiced 없음/짧은 입력은 `None` 방어.
   - 지표 산출 헬퍼: `_pitch_stability_cents`, `_robust_minmax`, `_dynamic_range_st`, `_longest_sustain_s` (순수 함수 → 단위 테스트 용이).
7. **`worker_audio/db.py`** — `session_metrics` INSERT 컬럼 5개 추가(snake_case 계약). `None`→SQL NULL.
8. **`worker-audio/requirements.txt`** — `librosa>=0.10,<1.0` 추가(numpy/soundfile는 기존). (이미 pytest 추가됨.)

### D. 테스트 (합성 신호 = 교체 트리거 측정)

9. **`worker-audio/tests/test_pitch.py`** (신규) — 고정 입력 → 기대 출력:
   - **사인파 440Hz 3s**: `f0_min/max≈440±기대오차`, `pitch_stability_cents≈0`(±작은 임계), `dynamic_range_st≈0`, `longest_sustain_s≈3`. (트리거 2: 정확도)
   - **글리산도 220→440Hz 3s**: `f0_min≈220, f0_max≈440`, `dynamic_range_st≈12`(1옥타브), 안정도 큼. (트리거 2)
   - **재현성**: 같은 입력 N회 분석 → 지표 분산이 허용 오차 내. (트리거 1)
   - **무음/초단음**: 지표 `None`, 예외 없음. (방어)
10. **`worker-audio/tests/test_processor.py`** — 신규 필드 회귀 추가.

---

## 작업 순서

1. 지표 수식 확정(본 문서) → `pitch.py` PitchExtractor 포트 + pYIN impl.
2. `test_pitch.py` 합성 신호 테스트 **먼저 작성**(TDD: 기대 범위 명시) → impl 보정.
3. processor에 5지표 산출 + 방어로직, `db.py` INSERT 확장.
4. `AddPitchMetrics` 마이그레이션 + 엔티티 매핑 + 서비스/컨트롤러 응답 확장.
5. e2e 신규 지표 단언 추가.
6. `typecheck && lint && npx jest`(unit) + `pytest`(worker) + 인프라 기동 e2e — 전부 실제 출력 확인.
7. 합성 신호 측정 수치(오차·재현성)로 **교체 트리거 판정**을 결과 보고에 첨부(pYIN 유지/CREPE 전환 판단).

## 리스크 / 완화

- **언어 간 컬럼 계약 드리프트**: 마이그레이션·엔티티·`db.py`·테스트 4곳 동기 → e2e가 실제 워커로 가드, 컬럼명 상수화.
- **pYIN 경계 정확도/옥타브 오류**: robust 백분위·대도약 제외로 완화; 트리거 위반 시 ADR-004 따라 CREPE 후속 슬라이스.
- **임계값 임의성**: ±700/±50cents·5/95 백분위는 합성 신호로 보정, 근거 기록.
- **짧은/무음 입력 NaN**: voiced 프레임 수 가드 → `None`, e2e/단위로 방어.
- **librosa 도입 무게**: numpy 동일 계열, torch 미도입 → 콜드스타트 영향 미미(ADR-004 의도).

## 검증 방법

- **합성 신호**(ADR-004 §29): 사인파/글리산도 고정 입력 → 기대 지표 오차 내 + N회 재현성 분산 임계 내. 수치 첨부 후 트리거 판정.
- **e2e**: 사인파 wav 업로드 → 워커 → `GET /:id` 의 `metric`에 5지표 존재·기대 범위, 소유자 격리 불변, 응답 포맷 `{code,message,data}`.
- **회귀**: 기존 duration_s/voiced_ratio·소유자 격리 e2e 유지.
- 전부 실제 실행 출력 첨부 후 "통과" 선언.

## ADR (이 슬라이스)

- **Decision**: pYIN(`PitchExtractor` 포트)로 5개 피치 지표 산출, `session_metrics` 컬럼 추가(1:1), 합성 신호 단위 테스트로 ADR-004 교체 트리거 1·2 자동 측정.
- **Drivers**: ADR-004 정합, 측정-후-결정 원칙, 추세 분석엔 일관성 우선.
- **Alternatives**: torchcrepe 선도입(트리거 전 위반), EAV 스키마(과설계) — 비채택.
- **Consequences**: librosa 의존 추가, 컬럼 5개 증가, 언어 간 계약 4곳 동기 필요.
- **Follow-ups**: weakness_flags 규칙+임계 보정(ROADMAP Week2), Next.js 추세 차트(Recharts)·세션 목록, Prometheus/Grafana/Loki 관측성, voiced_ratio를 pYIN voiced_flag 기반으로 정합, `XAUTOCLAIM` 재시도/DLQ(Week1 잔여), `apps/` 모노레포 이전.
