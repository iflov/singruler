# Plan — Week3 Slice: RAG 피드백 (KB 임베딩 + 하이브리드 검색 + citation 강제 생성)

> Status: **DRAFT (pending approval)** — 실행 승인 전까지 코드 변경 없음.
> Scope: PROJECT_SPEC §4(RAG)·§5(kb_documents/kb_chunks/feedback/feedback_citations)·§6(`/sessions/:id/feedback`·`/kb/reindex`). ADR-008 정본.
> 이 슬라이스는 제품의 **차별화 핵심**: 객관 지표(약점) → KB 근거 피드백. "두 데모처럼 보이지 않게"(SPEC §7) **지표→약점→근거 피드백** 한 줄 서사를 완성하는 RAG 레인.
> 선행: `week2-weakness-flags-slice.md`(weakness_flags 테이블·규칙 — **이 슬라이스 검색 쿼리의 입력**), `infra-terraform-gke-slice.md`(Vertex/OpenAI 시크릿·Workload Identity). pgvector 확장은 Week1 `InitAuth`에서 설치 완료(`CREATE EXTENSION vector`).
> 후행: `week3-oauth-google-slice.md`, `week4-journal-nlqa-slice.md`(SQL 라우팅 — 이 슬라이스는 **RAG 레인만**).

## 목표 한 줄

신규 **worker-rag**(Python, Redis Streams `feedback:jobs` 컨슈머 — worker-audio 패턴 본보기)가 세션의 `weakness_flags`를 입력으로 **하이브리드 검색**(pgvector 코사인 + `pg_trgm`)으로 KB 청크를 뽑아 **Gemini(Vertex)** 로 한국어 피드백을 생성하되, **(1) 최고 유사도 < 임계값이면 LLM을 호출하지 않고 "근거 없음"으로 종료**, **(2) 생성물이 실제 retrieved `chunk_id`를 인용하지 못하면 "근거 없음"으로 강등**(할루시네이션 가드). 임베딩은 `EmbeddingPort`(OpenAI `text-embedding-3-large`, **3072차원**), 생성은 `GenerationPort`(Vertex Gemini Flash) 추상화 뒤. KB(본인 작성 Obsidian 마크다운 보컬 기법 노트)는 **멱등 재인덱싱** 파이프라인으로 적재. API는 `GET /sessions/:id/feedback`(조회), `POST /sessions/:id/feedback`(재생성 잡 적재), `POST /kb/reindex`(재인덱싱 잡 적재).

## RALPLAN-DR Summary

### Principles

1. **근거 없으면 말하지 않는다**(AGENTS.md §5, ADR-008 통제3): 유사도 임계 미스 → LLM 스킵, citation 미검증 → 강등. 두 게이트가 이 슬라이스의 _제품_ 가치이자 _비용/할루시네이션_ 방어. 둘 다 고정 입력 테스트로 자동 측정.
2. **RAG vs SQL 분리**(AGENTS.md §5): 이 슬라이스는 "어떻게 연습?"(RAG)만. "가장 안정적 세션?"(SQL)·`/ask` 라우팅은 week4. weakness_flags는 SQL로 읽되, *해석 생성*은 RAG.
3. **provider 추상화 뒤로**(ADR-008): 임베딩·생성 각각 포트. 모델 문자열은 설정값. OpenAI→BGE-M3/Solar, Gemini→타 LLM 교체 시 impl만 교체.
4. **언어 간 계약 = 마이그레이션이 소스 오브 트루스**(worker-audio 6곳 패턴 재현). Python(worker-rag write) ↔ Node(API read) 드리프트를 바인딩 테스트로 차단.
5. **적정 규모**(ADR-005/008): KB는 수십~수백 청크. ANN 인덱스 없이 정확(brute-force) 코사인 스캔으로 충분 → **3072차원 인덱스 한계 함정 회피**(아래 §차원/인덱스 결정). 인덱스는 측정된 트리거에서 도입.

### Decision Drivers (top 3)

1. **차원/인덱스 결정의 객관화**: text-embedding-3-large=**3072차원** → pgvector ivfflat·hnsw는 **2000차원 인덱스 한계**. 잘못 설계하면 인덱스 생성 자체가 실패. → "인덱스 없이 정확 스캔" + 명시 트리거가 정답(아래).
2. **두 게이트(임계·citation)의 의미 있는 실측**: 단순 "피드백 생성됨" 단언은 할루시네이션을 통과시킴 → 임계 미스 스킵·citation 강등을 *고정 입력*으로 단언(가짜 임베딩/가짜 생성 어댑터).
3. **계약 커플링 + 비용**: 테이블 4개 신설 + Python write ↔ Node read 동기. 임베딩/생성은 외부 유료 호출 → 멱등 재인덱싱(중복 임베딩 방지)·캐싱·레이트리밋이 비용축.

### Viable Options

**O-차원/인덱스 (핵심 결정)**

- **(A, 채택) `vector(3072)` 저장 + ANN 인덱스 없음(정확 코사인 스캔) + `pg_trgm` GIN(키워드)**: KB 수백 청크에서 `ORDER BY embedding <=> $q LIMIT k` 전수 스캔은 sub-ms. pgvector의 ivfflat/hnsw **2000차원 한계**를 아예 우회. 풀 충실도 유지. 인덱스 도입 트리거: 청크 수 ≳ 1만.
- (B, 폴백) **차원 축소** `dimensions` 파라미터로 1536/1024 → `vector(N)` + HNSW: OpenAI Matryoshka(ADR-008). 한국어 품질 소폭 손실 가능, 인덱스 가능. 청크 폭증 시 전환.
- (C, 폴백) **`halfvec(3072)` + HNSW**(pgvector 0.7+, 인덱스 4000차원까지): 저장은 `vector(3072)`, 인덱스는 `halfvec` 캐스트. 이미지 pgvector 버전 확인 필요. B/C는 트리거 시 재론.
- (D, 비채택) `vector(3072)` + ivfflat/hnsw 직접: **인덱스 생성 실패**(2000차원 초과). 금지.

**O-하이브리드 검색 결합**

- **(A, 채택) RRF**(Reciprocal Rank Fusion, k=60): 벡터 top-N · trgm top-N 각 순위 → `1/(k+rank)` 합산. 스코어 스케일 불일치(코사인 vs trgm 유사도)를 순위로 흡수 → 견고. 한국어 보강(ADR-008).
- (B, 비채택) 가중합 `α·cos + (1-α)·trgm`: 스케일 보정·α 튜닝 부담.

**O-citation 형식**

- **(A, 채택) 구조화 출력**: Gemini에 `{ "body": str, "cited_chunk_ids": [str] }` JSON 강제(인용 규칙 prefix). 후처리로 `cited_chunk_ids ⊆ retrieved_ids` 검증, 교집합만 `feedback_citations`에 매핑. 교집합 0 → "근거 없음" 강등(저장 안 함).
- (B, 비채택) 본문 내 `[#chunk_id]` 마커 파싱: 정규식 취약·환각 ID 혼입.

**O-잡 큐 / 트리거**

- **(A, 채택) `feedback:jobs` 스트림 + `rag-workers` 컨슈머 그룹**(ADR-003 분리). 잡 `type` 필드로 `feedback`/`reindex` 디스패치(단일 컨슈머). XACK 후 멱등. `analysis:jobs`와 물리 분리.
- (B, 비채택) reindex 동기 API 처리: 임베딩 호출이 Node로 샘 → 추상화 경계 위반(임베딩은 worker-rag 소유).

**선택: 차원/인덱스 A(vector 3072 + 인덱스 없음) + 검색 RRF + citation 구조화출력 + feedback:jobs 분리.**

---

## RAG 런타임 상수 (이 슬라이스에서 고정 — ADR-008 보강 대상)

- **EMBEDDING_MODEL = "text-embedding-3-large", EMBEDDING_DIM = 3072**. 마이그레이션 `vector(3072)` ↔ OpenAI 응답 차원 ↔ 가짜 어댑터 차원이 **반드시 일치**(미니 계약면 — `dynamic_range_st`처럼 양쪽 동기). 차원 변경 시 재인덱싱 필수 → `embedding_model` 컬럼에 스탬프.
- **GENERATION_MODEL = "gemini-2.5-flash"**(설정값, ADR-008 — 라인업 변동성 흡수). provider=`vertex`.
- **SIMILARITY_THRESHOLD = 0.30**(코사인 유사도 = `1 - (embedding <=> q)`, 범위 [0,2] 거리 → 유사도). **1차값** — §검증의 평가셋(Recall@k)으로 보정, 근거를 결과 보고에 첨부. 임계 미스 → LLM 스킵.
- **RETRIEVE_K = 6**(벡터·trgm 각 후보), **TOP_K = 4**(RRF 후 생성 컨텍스트로 투입), **RRF_K = 60**.
- **CHUNK_TARGET_TOKENS ≈ 400, CHUNK_OVERLAP ≈ 80**(마크다운 헤딩 경계 우선 분할). 토큰 추정은 문자수 근사(외부 토크나이저 의존 회피, 1차값).
- **KB type = 'technique'만 이번 슬라이스**(본인 작성 보컬 기법 노트). `'journal'`은 week4. **외부 음원/저작권 자료 금지**(AGENTS.md §5 가드레일) — 소스는 본인 작성 마크다운만.

## 데이터 모델 (이 슬라이스에서 확정 — 마이그레이션 = 계약 소스)

PROJECT_SPEC §5 정합. `vector(N)`의 N=**3072** 확정.

```sql
kb_documents(
  id uuid PK, source_path text UNIQUE, title text, type varchar(16) CHECK(type IN ('technique','journal')),
  content_hash varchar(64), updated_at timestamptz, created_at timestamptz)
kb_chunks(
  id uuid PK, doc_id uuid FK→kb_documents ON DELETE CASCADE,
  chunk_index int, content text, content_hash varchar(64),
  embedding vector(3072), embedding_model varchar(64), created_at timestamptz,
  UNIQUE(doc_id, chunk_index))            -- 멱등 재인덱싱 키
feedback(
  id uuid PK, session_id uuid FK→sessions ON DELETE CASCADE,
  body text, model varchar(64), status varchar(16) CHECK(status IN ('grounded','no_evidence')),
  flags_hash varchar(64),                 -- weakness_flags 조합 해시(캐싱·재생성 키)
  created_at timestamptz)
feedback_citations(
  feedback_id uuid FK→feedback ON DELETE CASCADE, chunk_id uuid FK→kb_chunks ON DELETE CASCADE,
  PRIMARY KEY(feedback_id, chunk_id))
-- 인덱스: GIN trgm on kb_chunks.content (USING gin (content gin_trgm_ops)).
--         embedding ANN 인덱스는 이번 슬라이스에서 생성 안 함(정확 스캔). 트리거 시 도입.
--         idx feedback(session_id), idx kb_chunks(doc_id).
```

- **content_hash**(문서·청크): SHA-256. 재인덱싱 시 동일 해시면 **재임베딩 스킵**(비용 가드). 변경된 청크만 OpenAI 호출.
- **flags_hash**: 정렬된 `(tag,severity)` 조합 SHA-256. 같은 약점 조합엔 기존 `feedback` 재사용(ADR-008 통제1 캐싱). `POST` 재생성은 `force`로 무효화.
- **status='no_evidence'**: 임계 미스 또는 citation 0건. **body는 고정 문구**("현재 근거가 될 KB 항목을 찾지 못했습니다…"), `feedback_citations` 0건. → 할루시네이션 대신 정직한 빈손.

## 계약면 (Contract Surface — 동기 필수)

worker-rag(write) ↔ Node API(read) 경계. worker-audio 6곳 패턴 재현.

1. 마이그레이션 SQL — 신규 `CreateKbAndFeedback`(테이블 4 + trgm 확장/인덱스).
2. 엔티티(신규) — `src/feedback/entities/{kb-document,kb-chunk,feedback,feedback-citation}.entity.ts`.
3. 응답 인터페이스 — `FeedbackResponse`(+ `CitationResponse`) (`src/feedback/feedback.service.ts`).
4. 응답 매핑 — `toFeedbackResponse`.
5. Python 데이터클래스 — `Chunk`·`FeedbackResult` (`worker_rag/models.py`) + INSERT 컬럼(`worker_rag/db.py`).
6. **미니 계약면**: `EMBEDDING_DIM=3072` ↔ 마이그레이션 `vector(3072)` ↔ 가짜/실제 임베딩 어댑터 출력 차원. 셋 중 하나 바뀌면 셋 다 + 재인덱싱.

→ **바인딩 테스트**(D-아래): Python dataclass 필드 ↔ db.py INSERT 컬럼 ↔ 엔티티 `name:` ↔ 응답 필드 집합 일치. 단순 e2e "필드 존재"는 silent NULL 통과 → 불충분.

## 변경/추가 파일 · 함수

### A. 스키마 (마이그레이션 — Node 소스 오브 트루스)

1. **신규 `src/database/migrations/<ts>-CreateKbAndFeedback.ts`**
   - `up()`: `CREATE EXTENSION IF NOT EXISTS pg_trgm`; 위 4 테이블 `CREATE TABLE`; `CREATE INDEX … USING gin (content gin_trgm_ops)`; `idx feedback(session_id)`·`idx kb_chunks(doc_id)`. `vector(3072)` 컬럼. **ANN 인덱스 미생성**(주석으로 트리거 명시).
   - `down()`: 역순 DROP. (기존 마이그레이션 불변 — 전진.) `pg_trgm`은 DROP하지 않음(다른 사용 가능성, IF NOT EXISTS 멱등).
   - **배포 순서 계약**: 마이그레이션이 worker-rag 배포보다 먼저(신규 컬럼 INSERT 실패 방지). + **weakness_flags 선행 마이그레이션 의존** 명시.

### B. NestJS API (`src/`) — read-only(생성은 워커)

2. **신규 `src/feedback/` 모듈**: `feedback.module.ts`·`feedback.controller.ts`·`feedback.service.ts` + entities 4개.
   - `FeedbackController`(`@UseGuards(JwtAuthGuard)`, `{ path: 'sessions/:id/feedback', version:'1' }` 및 `kb`):
     - `GET /v1/sessions/:id/feedback` → 소유자 검증(세션이 user의 것) → 최신 `feedback`(+citations) 또는 `null`/`status='pending'`(아직 미생성). `ParseUUIDPipe`.
     - `POST /v1/sessions/:id/feedback` → 소유자 검증 → `force`면 캐시 무효화 → `feedback:jobs`에 `{type:'feedback', sessionId, userId}` 적재 → `{code,message:'ok',data:{status:'queued'}}`(202 의미). **생성은 워커가**.
     - `POST /v1/kb/reindex` → (관리/본인) → `feedback:jobs`에 `{type:'reindex'}` 적재.
   - `FeedbackService`: 소유자 격리 쿼리(`session.userId = principal`), `toFeedbackResponse`(body·model·status·createdAt + `citations:[{chunkId,docTitle,sourcePath,snippet}]`). 응답 포맷 `{code,message,data}` 인터셉터 유지.
   - 신규 producer 메서드: `src/infra/queue/session-jobs.producer.ts`에 `enqueueFeedback`/`enqueueReindex`(스트림 `FEEDBACK_STREAM` 기본 `feedback:jobs`) — 기존 `enqueueAnalysis`와 동일 `xAdd` 패턴.
3. **`src/app.module.ts`** — `FeedbackModule` 등록. **`src/config/env.validation.ts`** — `FEEDBACK_STREAM`·`FEEDBACK_GROUP` Joi 추가(키는 워커 측 .env; API는 스트림명만).

### C. Python worker-rag (`worker-rag/` — worker-audio 구조 1:1 미러)

구조: `worker-rag/worker_rag/{__init__,__main__,config,db,models,search,embedding,generation,reindex,pipeline}.py` + `worker-rag/{requirements.txt,README.md}` + `worker-rag/tests/`. 4. **`worker_rag/__main__.py`** — worker-audio `__main__` 복제: `xgroup_create`(BUSYGROUP 무시)·`xreadgroup`·`type` 디스패치(`feedback`→`pipeline.generate_feedback`, `reindex`→`reindex.run`)·`xack`·실패 시 로그(+`WORKER_ONCE`). 멱등: 이미 grounded feedback 있고 `force` 아님 → 스킵 후 ack. 5. **`worker_rag/config.py`** — `WorkerConfig`(redis_url, pg_dsn, stream=`feedback:jobs`, group=`rag-workers`, consumer, worker_once, block_ms) + RAG 상수(EMBEDDING_MODEL/DIM, GENERATION_MODEL, SIMILARITY_THRESHOLD, RETRIEVE_K, TOP_K, RRF_K) + provider 키(OPENAI_API_KEY, VERTEX_PROJECT/LOCATION, KB_DIR). 키 부재 시 `WORKER_RAG_FAKE_PROVIDERS=1`로 가짜 어댑터(테스트·로컬). 6. **`worker_rag/embedding.py`** — `EmbeddingPort`(Protocol: `embed(texts:list[str])->list[list[float]]`, 차원=EMBEDDING_DIM) + `OpenAIEmbedding`(배치·레이트리밋 백오프·재시도) + `FakeEmbedding`(결정적 해시 기반 3072벡터 — 테스트용). 7. **`worker_rag/generation.py`** — `GenerationPort`(`generate(system:str, context:list[Chunk], flags)->GenResult{body,cited_chunk_ids}`) + `VertexGemini`(구조화 JSON 출력·인용규칙 시스템 prefix·재시도) + `FakeGeneration`(주어진 chunk_ids 중 일부 인용/혹은 환각 ID — 강등 테스트용). 8. **`worker_rag/search.py`** — `hybrid_search(conn, query_text, query_embedding) -> list[ScoredChunk]`: ① 벡터 `ORDER BY embedding <=> %s::vector LIMIT RETRIEVE_K`(코사인), ② trgm `ORDER BY similarity(content,%s) DESC LIMIT RETRIEVE_K`, ③ **RRF 병합**(`_rrf(rank_lists, k=RRF_K)`) → TOP_K. **최고 코사인 유사도 반환**(임계 게이트 입력). 순수함수 `_rrf`는 DB 없이 테스트. 9. **`worker_rag/pipeline.py`** — `generate_feedback(config, session_id, force)`:

- weakness_flags 읽기(`SELECT tag,severity,evidence FROM weakness_flags WHERE session_id=%s`) → 쿼리 텍스트 구성(tag→자연어 매핑) + `flags_hash`.
- 캐시: 동일 `flags_hash` grounded feedback 존재 & not force → 스킵.
- `embed([query])` → `hybrid_search` → **게이트1**: `max_cos < SIMILARITY_THRESHOLD` → `_store_no_evidence` 후 종료(LLM 미호출).
- 통과 시 `generate(...)` → **게이트2**: `valid = set(cited_chunk_ids) ∩ retrieved_ids`; `valid==∅` → `_store_no_evidence`(환각 폐기). 아니면 트랜잭션으로 기존 feedback/citations 교체(재생성) + `feedback(status='grounded')` + `feedback_citations`(valid만).

10. **`worker_rag/reindex.py`** — `run(config)`: `KB_DIR` 마크다운 워크 → 문서별 `content_hash` 비교(`kb_documents` upsert by `source_path`) → 변경 문서만 청킹(`_chunk_markdown`) → 청크별 `content_hash`로 **변경 청크만 재임베딩**(배치) → `kb_chunks` upsert `ON CONFLICT(doc_id,chunk_index)`. 삭제된 소스 문서 정리. **멱등**: 2회 연속 실행 시 2회차 임베딩 호출 0·청크 수 불변.
11. **`worker_rag/db.py`** — psycopg(worker-audio 패턴): `read_weakness_flags`, `vector_candidates`/`trgm_candidates`, `upsert_document/chunks`, `replace_feedback`(txn: 기존 삭제→삽입), `store_no_evidence`. `vector(3072)`는 `'[...]'` 리터럴 또는 `pgvector.psycopg` 어댑터(requirements에 `pgvector` 추가). `None`→NULL.
12. **`worker-rag/requirements.txt`** — `redis`,`psycopg[binary]`,`pgvector`,`openai`,`google-genai`(또는 `google-cloud-aiplatform`),`pytest`. (실제 SDK명은 ADR-008/문서 확인 후 확정 — provider impl 단계에서.)

### D. 테스트 (고정 입력 = 두 게이트 + 멱등 + 계약 측정)

13. **`worker-rag/tests/test_search.py`** — `_rrf` 순수함수: 벡터/trgm 순위 고정 → RRF 순위 기대값. 코사인 유사도→임계 비교 경계.
14. **`worker-rag/tests/test_pipeline.py`** (가짜 어댑터, DB는 인메모리 fake 또는 monkeypatch):
    - **게이트1(임계 스킵)**: `FakeEmbedding`이 KB와 먼 벡터 → `max_cos < 0.30` → `GenerationPort.generate` **호출 0회**(spy) → `status='no_evidence'`, citations 0.
    - **게이트2(citation 강등)**: 검색은 통과하나 `FakeGeneration`이 **retrieved에 없는 chunk_id만** 인용 → `status='no_evidence'`, 환각 본문 **미저장**.
    - **정상 경로**: 일부 retrieved 인용 → `status='grounded'`, `feedback_citations ≥ 1`, valid 교집합만 매핑.
    - **캐시/재생성**: 동일 `flags_hash` 2회 → 2회차 LLM 미호출(캐시); `force=True` → 기존 feedback/citations 교체(중복 누적 없음).
15. **`worker-rag/tests/test_reindex.py`** — 고정 마크다운 2개 → 1회차 N청크·임베딩 N회; **2회차 임베딩 0회·청크 N 불변**(멱등); 1개 문서 내용 변경 → 그 문서 청크만 재임베딩.
16. **`worker-rag/tests/test_contract.py`** — worker-audio 패턴: `Chunk`/`FeedbackResult` 필드 ↔ `db.py` INSERT 컬럼 ↔ `src/feedback/entities/*` `name:` ↔ `feedback.service.ts` 응답 필드 집합 일치. **`EMBEDDING_DIM==3072` ↔ 마이그레이션 `vector(3072)` 문자열** 단언.
17. **`test/app.e2e-spec.ts`**(NestJS) — 소유자 격리: 타 유저 세션 `GET/POST .../feedback` → 404. 미생성 세션 GET → `data:null`(또는 status). POST → 잡 적재(`xAdd` 모킹/스파이 또는 큐 길이) → `{code,message:'ok'}`. `/kb/reindex` 적재. **실제 LLM 호출 없음**(워커 미기동 e2e는 적재까지만; 풀 파이프라인은 worker-rag pytest가 가짜 어댑터로 커버).

---

## 작업 순서 (TDD)

1. `worker-rag/` 스캐폴드(config 상수·models 데이터클래스·포트 Protocol 시그니처) + `requirements.txt`.
2. `test_search.py`(RRF·임계 경계) **먼저** → `search.py` 구현.
3. `test_pipeline.py`(게이트1·게이트2·캐시·재생성, 가짜 어댑터) **먼저** → `pipeline.py`·`db.py`·`embedding/generation` Fake 구현. 실제 OpenAI/Vertex impl은 포트 뒤 별도(키 있을 때만 통합 점검).
4. `test_reindex.py`(멱등·증분) **먼저** → `reindex.py` 구현.
5. `__main__.py` 디스패치 + `test_contract.py` 바인딩.
6. 마이그레이션 `CreateKbAndFeedback`(테이블4 + trgm + `vector(3072)`) → 엔티티4 → `feedback.service`(인터페이스·매핑·소유자 격리) → controller → producer `enqueueFeedback/Reindex` → `app.module`/env.
7. e2e: 소유자 404·미생성 null·POST 적재·reindex 적재.
8. 검증: `pytest`(worker-rag) + `typecheck && lint && jest`(unit) + 인프라 기동 e2e — 전부 실제 출력. **임계값 평가셋 측정**(Recall@k) 표로 정리 → `SIMILARITY_THRESHOLD` 보정 근거 결과 보고에 첨부.

## 리스크 / 완화

- **3072차원 인덱스 한계(HIGH)**: ivfflat/hnsw 2000차원 초과 생성 실패 → **ANN 인덱스 미생성·정확 스캔**으로 우회(KB 소규모). 트리거(청크≳1만): `dimensions` 축소(B) 또는 `halfvec` HNSW(C). 마이그레이션 주석·ADR에 박음.
- **차원 미니 계약(HIGH)**: 3072가 마이그레이션·OpenAI 응답·가짜 어댑터 3곳에 존재 → `test_contract`로 강제. 차원 변경 = 재인덱싱(`embedding_model` 스탬프로 혼재 분리).
- **citation 환각(HIGH = 제품 핵심)**: 구조화 출력 + `cited ⊆ retrieved` 교집합 검증, 0건 강등·미저장. `test_pipeline` 게이트2로 고정 입력 측정.
- **임계값 1차값(MED)**: 0.30은 가설 → 평가셋 Recall@k로 보정, 근거 첨부. 스킵 동작 자체는 가짜 임베딩으로 테스트(임계 변경과 독립).
- **계약 드리프트(MED)**: 바인딩 테스트(D-16) + e2e 소유자/널 단언. 단순 존재 단언 금지.
- **재인덱싱 비용/중복(MED)**: `content_hash` 증분 임베딩 + `ON CONFLICT(doc_id,chunk_index)` upsert + 멱등 테스트(2회차 0호출).
- **잡 멱등/재처리(MED)**: `feedback:jobs` XACK, 동일 `flags_hash` grounded면 스킵. Spot 재기동 시 미ack 잡 재처리해도 캐시로 중복 생성 방지. (XAUTOCLAIM/DLQ는 worker-audio와 공통 후속.)
- **provider 키/레이트리밋/실패(MED)**: 포트 뒤 백오프·재시도·배치. 키는 Secret/Workload Identity(선행 infra 슬라이스). `WORKER_RAG_FAKE_PROVIDERS`로 키 없는 CI 통과.
- **선행 의존(MED)**: weakness_flags 테이블 없으면 쿼리 실패 → week2-weakness-flags-slice 선행 명시, 마이그레이션 순서 계약.
- **RAG/SQL 경계(LOW)**: 이 슬라이스는 RAG만. SQL 라우팅·`/ask`·journal type은 week4로 분리 유지.
- **KB 저작권(LOW, 가드레일)**: 소스는 본인 작성 `type='technique'` 마크다운만. 외부 음원/가사 끌어오지 않음.

## 검증 방법

- **게이트1(임계 스킵)**: 가짜 임베딩 먼 벡터 → `generate` 호출 0회(spy)·`no_evidence`. 실측 단언.
- **게이트2(citation)**: 환각 ID만 인용 → 강등·미저장 / 일부 valid → `grounded`·citations≥1·교집합만.
- **멱등 재인덱싱**: 2회 연속 → 2회차 임베딩 0회·청크 수 불변; 문서 변경 → 해당 문서만 재임베딩.
- **소유자 격리**: 타 유저 세션 feedback GET/POST → 404.
- **임계 보정(ADR-008 패턴)**: 본인 노트 기반 소형 평가셋(질문→기대 관련 청크)으로 Recall@k 측정 → 임계값 표로 첨부 후 확정.
- **계약**: 바인딩 테스트 통과(Python↔엔티티↔응답↔차원).
- 전부 실제 실행 출력 첨부 후 "통과" 선언.

## Acceptance Criteria (testable)

- [ ] 게이트1: 최고 유사도 < `SIMILARITY_THRESHOLD` 입력 → LLM 미호출 + `status='no_evidence'` + citations 0.
- [ ] 게이트2: 생성 인용이 retrieved에 없으면 강등(미저장), 일부 유효하면 `status='grounded'` + `feedback_citations ≥ 1`(valid 교집합만).
- [ ] 멱등: reindex 2회차 임베딩 0회·청크 수 불변; 변경 문서만 재임베딩.
- [ ] 재생성: `force` 시 기존 feedback/citations 교체(중복 누적 없음); 동일 `flags_hash` non-force는 캐시 재사용(LLM 미호출).
- [ ] 차원 계약: `EMBEDDING_DIM=3072` == 마이그레이션 `vector(3072)`; 바인딩 테스트 통과.
- [ ] 소유자 격리: 타 유저 세션 feedback 404.
- [ ] 큐: `POST /sessions/:id/feedback`·`/kb/reindex` → `feedback:jobs` 적재 확인, 응답 `{code,message:'ok',data}`.
- [ ] `pytest(worker-rag) && typecheck && lint && jest && e2e` 전부 초록 + 임계값 Recall@k 측정표 첨부.

## ADR (이 슬라이스)

- **Decision**: worker-rag(신규, `feedback:jobs`/`rag-workers` 컨슈머)가 weakness_flags → 하이브리드 검색(pgvector 코사인 + pg_trgm, RRF) → Gemini(Vertex) 생성. **유사도 임계 미스 시 LLM 스킵**, **citation `cited⊆retrieved` 미검증 시 "근거 없음" 강등**. 임베딩 `EmbeddingPort`(OpenAI 3-large, **3072차원**)·생성 `GenerationPort`(Vertex Gemini Flash) 추상화. 테이블 4개 신설.
- **차원/인덱스 결정(핵심)**: `vector(3072)` 저장 + **ANN 인덱스 미생성(정확 코사인 스캔)** — pgvector ivfflat/hnsw 2000차원 한계 회피, KB 소규모로 정당. 인덱스 트리거(청크 ≳1만): `dimensions` 축소(Matryoshka) 또는 `halfvec` HNSW. trgm는 GIN 생성.
- **citation 검증 결정**: 구조화 JSON 출력(`{body,cited_chunk_ids}`) → 교집합 검증 → `feedback_citations` 매핑, 0건은 `status='no_evidence'`.
- **임계 결정**: `SIMILARITY_THRESHOLD=0.30` 1차값, 평가셋 Recall@k로 보정·근거 첨부. 스킵 동작은 가짜 임베딩 고정 입력으로 테스트.
- **Drivers**: ADR-008 정합(best-of-breed·추상화·임계 스킵·캐싱), 제품 핵심(근거 없으면 침묵), 적정 규모(인덱스 없는 정확 스캔).
- **Alternatives considered**: `vector(3072)`+ivfflat/hnsw(인덱스 생성 실패·금지), 가중합 결합(스케일 튜닝 부담), 본문 마커 파싱(정규식 취약), reindex 동기 API(임베딩이 Node로 샘·추상화 위반) — 모두 비채택.
- **Consequences**: 테이블 4 + pg_trgm 확장, worker-rag 신규(키·레이트리밋·비용 관리), 계약면 6곳 동기, 배포 순서(weakness_flags→이 마이그레이션→worker-rag), 차원 변경 시 재인덱싱.
- **Follow-ups**: journal type + 객관지표 융합(week4), `/ask` RAG+SQL 라우팅(week4), prefix/컨텍스트 캐싱(ADR-008 통제4), rate limit(ADR-007 연동), ANN 인덱스 도입(청크 폭증 트리거), XAUTOCLAIM/DLQ(worker 공통), `apps/` 모노레포 이전, 실제 OpenAI/Vertex SDK 통합 점검(키 있는 환경).

---

## Consensus Trail

- **Planner v1 (본 문서)**: AGENTS.md §5·PROJECT_SPEC §4·5·6·ADR-008/003/005 + 실제 코드(worker-audio 컨슈머/계약테스트 패턴, sessions 소유자격리, 마이그레이션/엔티티) 기반 초안. 핵심 핫스팟(3072차원/인덱스 한계, citation 강제검증, 임계 스킵, provider 추상화, 큐 분리, 멱등 재인덱싱, RAG/SQL 분리) 전부 계약면·리스크·AC에 반영. → Architect/Critic 검토 대기.
