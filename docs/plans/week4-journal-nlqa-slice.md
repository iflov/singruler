# Plan — Week4 Slice: 세션 저널 + 자연어 Q&A (RAG+SQL 라우팅)

> Status: **DRAFT (pending approval)** — 구현 에이전트에 넘길 정본. 실행 승인 전까지 소스 코드 변경 없음.
> Scope: ROADMAP Week 4 "세션 저널 + 자연어 Q&A(RAG+SQL 라우팅)". ROADMAP §잘라낼 수 있는 것에 명시된 **컷 가능 슬라이스**. 시간 부족 시 MVP 컷 라인(아래)까지만 출시하고 나머지는 후속으로.
> 선행: week3-rag-feedback-slice(KB 인프라 — kb_documents/kb_chunks/하이브리드 검색/생성 provider)가 완료되어야 RAG 레인 구현 가능. week3가 미완료면 §MVP 컷 라인 A(저널+SQL 레인 단독)까지만 진행 가능.

---

## 목표 한 줄

`POST /sessions/:id/journal`로 주관 입력을 저장·KB 임베딩하고, `POST /ask`가 **규칙 기반 라우터**로 질의를 분류해 — "어떻게 연습?"류는 RAG(KB 검색+Gemini 생성+citation) / "가장 안정적 세션?"류는 **파라미터화된 화이트리스트 SQL 집계** — 로 응답하되, 모든 레인에서 `user_id` 소유자 격리를 강제한다.

---

## MVP 컷 라인 (ROADMAP "잘라낼 수 있는 것")

ROADMAP은 "자연어 Q&A → 저널"을 명시적 컷 후보로 지정. 세 단계로 축소 가능:

| 컷 라인      | 포함 내용                                                  | 조건                      |
| ------------ | ---------------------------------------------------------- | ------------------------- |
| **A (최소)** | 저널 CRUD(임베딩 없음) + SQL 레인만(rule-based 라우터)     | week3 미완 또는 시간 부족 |
| **B (권장)** | A + 저널 임베딩(KB type=journal) + RAG 레인                | week3 완료, 시간 보통     |
| **C (풀)**   | B + LLM 분류기 fallback + `/ask`에 sessionId 컨텍스트 주입 | 시간 충분                 |

**"절대 안 자르는 것"(ROADMAP)에 이 슬라이스는 포함되지 않음** — 인증→업로드→지표→약점→RAG 피드백 서사가 주축. 이 슬라이스가 빠져도 핵심 서비스는 동작한다.

---

## 설계 결정 (핵심 3개)

### D-1. SQL 레인 주입 안전성 — 화이트리스트 템플릿

**결정**: LLM이 SQL을 생성하게 하지 않는다. 라우터가 **의도 키(enum)** 를 분류하면, 의도 키를 `Map<IntentKey, QueryTemplate>`에서 조회해 **파라미터화된 고정 쿼리**를 실행한다.

```
질의 → 라우터(IntentKey) → 화이트리스트 Map → TypeORM parameterized query
                                  ↓ (키 없음)
                             RAG 레인 fallback 또는 "이해 불가"
```

- 쿼리 파라미터: `userId` (소유자 격리), `limit` (고정 상수). 외부 입력은 파라미터 바인딩만.
- 모든 템플릿은 `WHERE s.user_id = :userId` 조건을 **제거 불가 구조**로 내장.
- 새 SQL 의도를 추가하려면 `sql-templates.ts`에 명시적 등록 필요(화이트리스트 확장 원칙).

**비채택**: LLM이 SQL 생성 → 프롬프트 인젝션·DROP/UPDATE 리스크, user_id 누락 위험.

### D-2. 라우팅 전략 — 규칙 기반 우선, LLM fallback은 컷 C

**결정**: MVP(컷 B까지)는 **키워드 규칙 기반 분류**로 충분.

- SQL 신호어: `가장`, `최고`, `최저`, `평균`, `몇 번`, `몇 회`, `언제`, `순서`, `목록`, `비교`, `어떤 세션`, `최근 N회`
- RAG 신호어: `어떻게`, `방법`, `연습`, `발성`, `팁`, `개선`, `조언`, `해야`, `줄이려면`, `높이려면`, `이유`
- `AMBIGUOUS`(양쪽 신호 없음 또는 혼재) → **RAG fallback** (SQL 주입 불가 쪽이 기본값으로 안전)

LLM 라우터(컷 C): 입력 분류를 Gemini Flash로 처리하면 모호 질의 정확도 개선 가능. 그러나 레이턴시 1회+비용 추가. 규칙 기반이 실제 정확도 부족이 측정되면 도입.

### D-3. 저널 임베딩 — KB type=journal로 기존 인프라 재사용

**결정**: 저널 body를 week3 `kb_chunks` 테이블에 `type='journal'` 문서로 삽입한다. 청킹 불필요(저널은 단일 청크). 세션 메타(날짜, 지표 요약)를 prefix로 붙여 검색 맥락 강화.

```
저널 저장 → EmbeddingProvider.embed(body) → kb_chunks INSERT (doc.type='journal')
```

- 재임베딩 트리거: 저널 수정 시 기존 청크 upsert.
- 컷 A에서는 임베딩 없음(body 저장만). 나중에 KB 편입 가능.

---

## 데이터 모델 신규 (이 슬라이스)

### session_journals 테이블

```sql
CREATE TABLE session_journals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL,
  user_id uuid NOT NULL,  -- 소유자 격리 직접 쿼리용 비정규화
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_sj_session
    FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
  CONSTRAINT fk_sj_user
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT uniq_sj_session UNIQUE (session_id)  -- 세션당 저널 1개
);
CREATE INDEX idx_sj_user_id ON session_journals (user_id);
```

> `UNIQUE (session_id)`: 세션당 저널 1개(upsert 패턴). 복수 저널이 필요하면 후속 슬라이스에서 제약 변경.

### 선행 week3 테이블 (재사용 — 이 슬라이스에서 생성 안 함)

week3-rag-feedback-slice에서 생성 예정:

```sql
kb_documents(id, source_path, title, type varchar,  -- 'technique' | 'journal'
             updated_at)
kb_chunks(id, doc_id FK, chunk_index, content,
          embedding vector(N), ts_content tsvector)
feedback(id, session_id FK, body, model, created_at)
feedback_citations(feedback_id FK, chunk_id FK)
```

---

## SQL 레인 화이트리스트 쿼리 목록

`src/ask/lanes/sql-templates.ts`에 등록. 모든 쿼리는 TypeORM `QueryBuilder` 또는 `query(sql, [params])` 파라미터 바인딩 사용. 문자열 보간(`${userId}`) 절대 금지.

| IntentKey                | 의도 예시                                  | 집계 기준                                             |
| ------------------------ | ------------------------------------------ | ----------------------------------------------------- |
| `most_stable`            | "가장 안정적인 세션", "피치 흔들림 적은"   | `pitch_stability_cents ASC NULLS LAST LIMIT 5`        |
| `best_range`             | "음역이 가장 넓은", "다이나믹 레인지 높은" | `dynamic_range_st DESC NULLS LAST LIMIT 5`            |
| `longest_sustain`        | "롱톤 가장 긴", "지속음 잘한"              | `longest_sustain_s DESC NULLS LAST LIMIT 5`           |
| `most_recent`            | "최근 세션", "지난번", "마지막"            | `s.created_at DESC LIMIT 5`                           |
| `top_n_by_metric`        | "최근 10회 중 안정적"                      | `pitch_stability_cents ASC LIMIT :n` (n 고정 상한 20) |
| `session_metric_summary` | "이번 세션 지표", "이 세션 어때"           | session_id WHERE user_id 단건 조회                    |

미등록 IntentKey → RAG fallback. 등록된 키라도 `userId` 파라미터 누락 시 예외.

---

## 계약면 (Contract Surface — 이 슬라이스)

이 슬라이스의 계약 동기화 지점:

1. **마이그레이션** — `AddSessionJournals.ts`: `session_journals` 테이블·제약·인덱스
2. **엔티티** — `src/journals/entities/journal.entity.ts`: `SessionJournal` (sessionId, userId, body, createdAt, updatedAt)
3. **응답 인터페이스** — `JournalResponse`, `AskResponse` (ask 모듈 내)
4. **라우터 IntentKey enum** — `src/ask/router/intent.types.ts`: SQL/RAG/AMBIGUOUS + 세부 키
5. **SQL 템플릿 맵** — `src/ask/lanes/sql-templates.ts`: IntentKey → QueryTemplate
6. **임베딩 호출** — `src/journals/journals.service.ts`의 `upsertChunk()`: week3 `EmbeddingProvider` 포트 의존

---

## 변경/추가 파일·함수

### A. 스키마 (마이그레이션)

**1. 신규 `src/database/migrations/<ts>-AddSessionJournals.ts`**

- `up()`: `session_journals` 테이블 + UNIQUE(session_id) + idx_sj_user_id.
- `down()`: `DROP TABLE IF EXISTS session_journals`.
- 배포 순서: 마이그레이션 먼저, API 배포 후.

### B. 저널 모듈 (`src/journals/`)

**2. `src/journals/entities/journal.entity.ts`** — `@Entity('session_journals')`.

- 컬럼: `id(uuid PK)`, `sessionId`, `userId`, `body(text)`, `createdAt`, `updatedAt`.
- `@OneToOne(() => Session)` @JoinColumn sessionId. `@ManyToOne(() => User)` userId.

**3. `src/journals/dto/upsert-journal.dto.ts`** — `body: string` (MinLength(1), MaxLength(5000)).

**4. `src/journals/journals.service.ts`** — `JournalsService`.

- `upsert(userId, sessionId, body)`:
  1. `sessions.findOne({ where: { id: sessionId, userId } })` — 없으면 `NotFoundException`(소유자 격리).
  2. `session_journals` upsert (ON CONFLICT session_id DO UPDATE body, updated_at).
  3. (컷 B이상) `embeddingProvider.embed(prefixed_body)` → `kbChunksRepo.upsert(...)` type='journal'.
- `findBySession(userId, sessionId)`: 소유자 검증 후 반환. 없으면 `null`.

**5. `src/journals/journals.controller.ts`** — `@Controller({ path: 'sessions/:sessionId/journal', version: '1' })`.

- `POST /` → `upsert(user.userId, sessionId, dto.body)`: 생성·수정 겸용.
- `GET /` → `findBySession(user.userId, sessionId)`.
- `@UseGuards(JwtAuthGuard)`, `@Param('sessionId', ParseUUIDPipe)` 패턴은 `SessionsController`와 동일.

**6. `src/journals/journals.module.ts`** — TypeOrmModule(SessionJournal, Session 엔티티), JournalsService, JournalsController. 컷 B이상: `EmbeddingModule` import(week3 제공).

### C. Ask 모듈 (`src/ask/`)

**7. `src/ask/router/intent.types.ts`** — IntentKey enum + `IntentClass('RAG'|'SQL'|'AMBIGUOUS')` 타입.

```ts
export const IntentKey = {
  // SQL 레인
  MOST_STABLE: 'most_stable',
  BEST_RANGE: 'best_range',
  LONGEST_SUSTAIN: 'longest_sustain',
  MOST_RECENT: 'most_recent',
  TOP_N_BY_METRIC: 'top_n_by_metric',
  SESSION_METRIC_SUMMARY: 'session_metric_summary',
  // RAG 레인
  HOW_TO_PRACTICE: 'how_to_practice',
  // 폴백
  AMBIGUOUS: 'ambiguous',
} as const;
```

**8. `src/ask/router/intent-classifier.ts`** — `IntentClassifier` 서비스.

- `classify(query: string): { intentClass: IntentClass; intentKey: IntentKey }`.
- 우선순위: SQL 신호어 → SQL 클래스 + 가장 구체적 IntentKey / RAG 신호어 → RAG / 둘 다 없음 → AMBIGUOUS→RAG fallback.
- 단위 테스트로 모든 케이스 커버 필수.

**9. `src/ask/lanes/sql-templates.ts`** — 화이트리스트 `Map<IntentKey, SqlTemplate>`.

```ts
interface SqlTemplate {
  // TypeORM DataSource.query()에 넘길 파라미터화 쿼리
  sql: string;
  // 질의에서 추출된 파라미터 (userId는 항상 포함, 외부 입력은 limit 등)
  buildParams: (ctx: SqlQueryContext) => unknown[];
}
```

- 모든 `sql` 문자열: `WHERE s.user_id = $1` 첫 파라미터 강제(buildParams가 userId를 첫 원소로 보장).
- 컴파일 타임 검사: 각 IntentKey에 대응 엔트리 없으면 TypeScript 에러(Record<SqlIntentKey, SqlTemplate> 형태).

**10. `src/ask/lanes/sql-lane.service.ts`** — `SqlLaneService`.

- `query(userId: string, intentKey: IntentKey, rawQuery: string): SqlLaneResult`.
- 템플릿 조회 → params 빌드(userId 주입) → `dataSource.query(sql, params)` → 결과 포맷.
- 알 수 없는 키 → `throw new UnprocessableEntityException('지원하지 않는 질의입니다')`.

**11. `src/ask/lanes/rag-lane.service.ts`** — `RagLaneService` (컷 B이상).

- week3 `SearchService.hybridSearch(query, userId, topK)` + `GenerationProvider.generate(query, chunks)` 재사용.
- citation 필수. 유사도 임계값 미만 → LLM 스킵 + `{ answer: '근거 있는 조언 없음', citations: [] }`.
- 컷 A: 이 파일은 stub(`throw new NotImplementedException`) 또는 미생성.

**12. `src/ask/ask.service.ts`** — `AskService` (오케스트레이터).

- `ask(userId: string, dto: AskDto): Promise<AskResponse>`:
  1. `intentClassifier.classify(dto.query)`.
  2. SQL 클래스 → `sqlLane.query(userId, intentKey, query)`.
  3. RAG 클래스/AMBIGUOUS → `ragLane.ask(userId, query, dto.sessionId)`.
  4. 응답: `{ lane: 'sql'|'rag', answer, citations?, rows? }`.

**13. `src/ask/dto/ask.dto.ts`** — `query: string`(MinLength 1, MaxLength 500), `sessionId?: string`(IsUUID optional).

**14. `src/ask/ask.controller.ts`** — `@Controller({ path: 'ask', version: '1' })`.

- `POST /` `@UseGuards(JwtAuthGuard)` → `askService.ask(user.userId, dto)`.
- 응답 포맷 `{ code, message, data }` — global interceptor 처리.

**15. `src/ask/ask.module.ts`** — IntentClassifier, SqlLaneService, RagLaneService, AskService, AskController, DataSource inject.

**16. `src/app.module.ts`** — `AskModule`, `JournalsModule` imports 추가.

### D. 테스트

**17. `src/ask/router/intent-classifier.spec.ts`** — 단위 테스트.

- "가장 안정적인 세션은?" → SQL / `most_stable`.
- "피치 흔들림이 적은 세션 3개" → SQL / `most_stable`.
- "어떻게 연습해야 해?" → RAG / `how_to_practice`.
- "발성 개선 팁 알려줘" → RAG / `how_to_practice`.
- "오늘 노래 어땠어?" → AMBIGUOUS → RAG fallback.
- 빈 문자열, 특수문자, SQL 인젝션 시도 문자열 (`DROP TABLE`, `1=1 OR`) → 위험 키워드가 SQL 신호어로 오분류되지 않음.

**18. `src/ask/lanes/sql-lane.service.spec.ts`** — 단위 테스트 (DataSource mock).

- `most_stable` 의도 → 생성된 쿼리 파라미터 첫 번째가 userId 확인.
- 타 사용자 userId로 재호출 → 파라미터만 바뀌고 SQL 구조 불변 확인(화이트리스트 증명).
- 미등록 IntentKey → `UnprocessableEntityException`.
- SQL 인젝션 시도 문자열이 `buildParams`에 userId로 들어가도 실제 DataSource.query 파라미터로 안전 바인딩됨 확인(mock에서 호출 파라미터 어설션).

**19. `src/ask/lanes/rag-lane.service.spec.ts`** — 단위 테스트 (SearchService, GenerationProvider mock).

- 정상 응답: `citations` 배열 비어있지 않음.
- 유사도 임계값 미만 mock → LLM 호출 0회, `"근거 있는 조언 없음"` 반환.

**20. `src/journals/journals.service.spec.ts`** — 단위 테스트.

- 소유자 검증: 다른 userId로 upsert → `NotFoundException`.
- 동일 sessionId 2회 upsert → body 갱신(ON CONFLICT 동작).
- (컷 B이상) upsert 성공 시 embeddingProvider.embed 호출 확인.

**21. `test/app.e2e-spec.ts` 추가**

- `POST /v1/sessions/:id/journal` 201 + body 저장 확인.
- `GET /v1/sessions/:id/journal` 200 + body 반환.
- 타 사용자 세션에 저널 POST → 404.
- `POST /v1/ask` `{ query: "가장 안정적인 세션은?" }` → `{ lane: 'sql', answer: ... }` 포맷 확인 + rows에 `session_id` 포함.
- `POST /v1/ask` `{ query: "어떻게 연습해야 해?" }` → `{ lane: 'rag', answer: ..., citations: [...] }` (week3 완료 후).
- `POST /v1/ask` SQL 인젝션 시도 query → 정상 응답 또는 `AMBIGUOUS→RAG`로 처리, 500/DB 오류 없음.
- 인증 없이 `POST /v1/ask` → 401.

---

## 작업 순서 (TDD)

1. **마이그레이션**: `AddSessionJournals.ts` 작성 + `pnpm migration:run` 로컬 확인.
2. **IntentClassifier 테스트 먼저**(D-17) → `intent.types.ts` → `intent-classifier.ts` impl → 테스트 통과.
3. **SQL 템플릿 + SqlLaneService 테스트 먼저**(D-18) → `sql-templates.ts` → `sql-lane.service.ts` impl → 인젝션 시도 케이스 포함 통과.
4. **저널 엔티티·DTO·서비스 테스트**(D-20) → `journal.entity.ts` → `journals.service.ts` → 소유자 격리 테스트 통과.
5. **저널 컨트롤러**: 패턴은 SessionsController 동일(`JwtAuthGuard`, `ParseUUIDPipe`, 응답 포맷).
6. **AskService + AskController**: 오케스트레이터 연결 + 라우팅 통합.
7. **RagLaneService**(컷 B — week3 완료 조건): week3 SearchService·GenerationProvider 주입, citation 강제, 임계값 가드.
8. **app.module.ts**: JournalsModule, AskModule 등록.
9. **e2e 추가**(D-21): 저널 CRUD + /ask SQL + /ask 인젝션 방어 + (week3 완료 시) /ask RAG citation.
10. **검증**: `typecheck && lint && jest --testPathPattern='ask|journal'` + e2e 실제 출력 확인.

---

## 리스크 / 완화

| 순위 | 리스크                                                                                                    | 심각도 | 완화                                                                                                                               |
| ---- | --------------------------------------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1    | **SQL 레인 주입 안전성**: 인텐트 분류 오류로 SQL 신호어에 잘못 매칭된 악의적 입력이 DB 쿼리에 혼입        | HIGH   | 화이트리스트 템플릿 + 파라미터 바인딩. 외부 입력은 파라미터로만. userId 항상 첫 번째 파라미터. 인젝션 시도 e2e 테스트.             |
| 2    | **라우팅 오분류 + 폴백 미정의**: 모호한 질의를 SQL로 잘못 분류해 관련 없는 집계 반환 또는 미등록 키로 500 | HIGH   | AMBIGUOUS→RAG 기본값(안전 방향). 미등록 키→UnprocessableEntity(500 아님). 오분류 케이스 단위 테스트 망라.                          |
| 3    | **소유자 격리 누락**: 저널 upsert·조회, SQL 쿼리 템플릿에서 userId 미검증 시 타 사용자 데이터 노출        | HIGH   | 저널 service: session 조회 시 `WHERE user_id=userId` 필수. SQL 템플릿: userId 첫 파라미터 구조 강제. e2e에 타 사용자 격리 케이스.  |
| 4    | **week3 선행 미완료**: kb_chunks/SearchService/GenerationProvider 없이 RAG 레인 구현 불가                 | MED    | MVP 컷 라인 A(저널+SQL 레인만)로 배포 가능하도록 AskService에 RagLane stub 분기. week3 완료 후 B로 업그레이드.                     |
| 5    | **생성 비용·레이턴시**: RAG 레인 호출마다 Gemini 생성 1회. `/ask`는 피드백보다 빈도 높을 수 있음          | MED    | ADR-008 통제 장치 재사용: 유사도 임계값 가드(임계 미만 LLM 스킵). ThrottlerGuard(기존). 추후 결과 캐싱(동일 쿼리+userId hash key). |

추가 주의 사항:

- **저널 임베딩 비용**: 저널 1개당 embed 1회(OpenAI). 세션당 1개이므로 피드백보다 부담 적음. 수정마다 재임베딩 발생 → 향후 debounce 여지.
- **`session_journals.user_id` 비정규화**: sessions 테이블과 중복이나 `/ask` SQL 레인에서 journal 직접 검색 시 JOIN 없이 격리 강제하기 위한 설계. 정합성은 FK + CASCADE로 보장.
- **UNIQUE(session_id)**: 세션당 저널 1개 제약. 여러 저널 필요 시 후속에서 제약 해제 + chunk_index 도입.

---

## 검증 방법

- **라우팅 정확도**: `intent-classifier.spec.ts` — SQL/RAG 케이스 전부 통과 + 인젝션 시도 RAG/AMBIGUOUS 처리 확인.
- **SQL 주입 방어**: `sql-lane.service.spec.ts` — mock DataSource 호출 파라미터에 userId가 첫 번째, 외부 입력은 나머지 파라미터로만 전달됨 어설션. e2e에 `'; DROP TABLE sessions; --"` 포함 query → 200 또는 AMBIGUOUS 처리, sessions 테이블 생존 확인.
- **소유자 격리**: 테스트용 유저 A·B 생성 → A 세션에 B 토큰으로 저널 POST → 404. `/ask` "가장 안정적 세션" → A 데이터만 반환(B 행 없음).
- **저널 upsert**: 동일 sessionId 2회 POST → 최신 body 반환, DB 행 1개.
- **SQL 레인 응답 포맷**: `{ lane: 'sql', answer: string, rows: SessionSummary[] }` 형태, `code/message/data` 래핑 확인.
- **RAG 레인 citation**(컷 B): `citations` 배열 비어있지 않음. 임계 미만 mock → `"근거 있는 조언 없음"`, LLM 호출 0.
- **전체**: `pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e` — 전부 초록. 실제 출력 첨부 후 "통과" 선언.

---

## Acceptance Criteria (testable)

- [ ] `POST /v1/sessions/:id/journal` → 201, body 저장. 동일 세션 재요청 → 200, body 갱신.
- [ ] `GET /v1/sessions/:id/journal` → 200, 저장된 body 반환. 저널 없으면 `data: null`.
- [ ] 타 사용자 세션에 저널 POST/GET → 404(`data: null`, `code != 200`).
- [ ] `POST /v1/ask { query: "가장 안정적인 세션은?" }` → `lane: 'sql'`, `answer`에 세션 정보, `rows`에 요청자 세션만 포함(타 사용자 세션 비노출).
- [ ] `POST /v1/ask { query: "어떻게 연습해야 해?" }` → `lane: 'rag'`, `citations` 비어있지 않음 (week3 완료 조건).
- [ ] `POST /v1/ask { query: "'; DROP TABLE sessions; --" }` → 500 없음, sessions 테이블 생존.
- [ ] `POST /v1/ask { query: "1=1 OR user_id='other-uuid'" }` → SQL 레인 매칭 없음, AMBIGUOUS→RAG 또는 "이해 불가".
- [ ] 인증 없이 `/ask`, `/sessions/:id/journal` → 401.
- [ ] `typecheck && lint && jest && e2e` 전부 초록.
- [ ] 컷 A(week3 미완 시): 저널 CRUD + SQL 레인 단독 동작, RAG 레인 stub은 "week3 선행 필요" 메시지 반환.

---

## 선행 의존성 체크리스트

week3-rag-feedback-slice 완료 여부 확인 후 진행:

- [ ] `kb_documents` / `kb_chunks` 테이블 존재 (마이그레이션 적용됨)
- [ ] `EmbeddingProvider` 포트 및 OpenAI impl 구현됨 (`src/rag/embedding/` 또는 유사 경로)
- [ ] `SearchService.hybridSearch()` 구현됨 (pgvector + pg_trgm)
- [ ] `GenerationProvider.generate()` 구현됨 (Gemini Vertex)

미완료 항목이 있으면 **컷 라인 A**로 시작, week3 완료 즉시 컷 B로 확장.

---

## Follow-ups (이 슬라이스 밖)

- `/ask` 결과 캐싱 (동일 userId + 쿼리 해시 → Redis TTL)
- SQL 레인 의도 확장 (비브라토·주간 추세 등)
- LLM 분류기 fallback (컷 C)
- 저널 임베딩 debounce (수정 빈도 높을 때 비용 최적화)
- 다중 저널 지원 (UNIQUE 제약 해제 + chunk_index)
- 저널 내용 기반 RAG 피드백 강화 (주관↔객관 융합)
