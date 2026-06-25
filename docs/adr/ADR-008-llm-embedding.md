# ADR-008 — LLM / 임베딩 (RAG: Embedding & Generation)

- **상태**: Accepted
- **결정일**: 2026-06-25
- **관련 결정**: ADR-005(pgvector 저장), ADR-007(rate limiting)

## 컨텍스트

vocal-log의 차별점인 RAG 피드백의 심장부. LLM API 호출 지점은 **두 군데**이고 서로 독립적이다:
1. **임베딩**: KB 텍스트(발성 기법 + 저널)를 벡터로 → pgvector 저장/검색.
2. **생성**: 검색된 청크 + 지표 → 한국어 피드백(인용 규칙 준수).

방침: **best-of-breed로 임베딩·생성을 각각 최적 선택**(둘은 결과를 주고받지 않으므로 벤더가 달라도 무방). 모든 호출은 **provider 추상화** 뒤에 둔다. 제약은 비용·운영 단순성.

---

## 결정 1 — 임베딩 = OpenAI `text-embedding-3-large` (시작값)

- **provider 추상화** 뒤에 두고, 모델 문자열은 코드 설정값으로.
- KB가 한국어지만 **양이 적고(수십~수백 청크) 어휘가 일상적**이라 다국어 API로 충분. <cite index="74-1">text-embedding-3-large는 한국어에서 small 대비 5~7포인트 개선되고, Matryoshka 차원 축소로 256~3072차원까지 조절해 저장 비용을 최적화</cite>할 수 있다.
- **API라 self-host 부담 0**: 이미 무거운 클러스터(self-host DB·워커·Redis 2개)에 임베딩 추론 서버를 더 얹지 않는다. (RabbitMQ를 안 들인 것과 같은 적정 규모 논리)

### 하이브리드 검색 (한국어 품질 보강)
<cite index="77-1">한국어는 벡터 검색에 BM25를 결합한 하이브리드 검색이 특히 효과적</cite>이다. → pgvector(의미) + 키워드 검색(`pg_trgm`/tsvector)을 결합해 임베딩 모델 의존도를 낮춘다.

### 교체 트리거 (측정 후 결정 — pYIN→CREPE와 동일 패턴)
작은 평가셋으로 "내 발성 노트 질문에 관련 청크가 상위 k개에 잡히는가"(Recall@k)를 측정. 부족하면 교체:
- <cite index="74-1">BGE-M3(MIT, 한국어 MTEB 최상위, self-host)</cite> 또는 <cite index="76-1">Upstage Solar(한국어 특화 API)</cite>.
- 단 BGE-M3는 추론 서버 self-host 부담이 따르므로, 교체는 측정으로 정당화될 때만.

---

## 결정 2 — 생성 = Gemini via Vertex AI (Flash 등급 시작)

- **provider 추상화** 뒤. 모델 문자열은 코드 설정값(라인업이 빠르게 바뀌므로 ADR에 특정 모델명 못박지 않음).
- **시작 등급 = Gemini 2.5 Flash**(품질·비용 균형). 단순 작업이면 Flash-Lite로 하향 가능.
- **왜 Vertex AI 경로인가**: 배포가 GCP(GKE·Cloud SQL 이전 경로·GCS)이므로 Vertex로 가면 **IAM·빌링·비밀 관리가 GCP로 통합**되고 **Workload Identity로 API 키를 안 들고 다녀도 됨**. "GCP 풀스택으로 RAG를 운영" 서사 완성.
- 품질은 셋(OpenAI/Claude/Gemini)이 이 작업에서 충분 → 결정축은 생태계 정합성. 추상화 덕에 영구 결정 아님.

> 프로토타입은 AI Studio 무료 등급(키 1개)으로 시작 가능하나, prod는 Vertex로 일원화.

---

## 결정 3 — 비용 통제 구조 (공통)

생성이 유일한 변동비. 단, 우리 사용량은 사실상 푼돈:
- 단가: <cite index="87-1">Gemini 2.5 Flash는 입력 100만 토큰당 $0.30, 출력 $2.50</cite>, <cite index="78-1">Flash-Lite는 $0.10/$0.40로 가장 저렴한 축</cite>. <cite index="83-1">Gemini 2.5 Flash는 대부분 작업에서 GPT-4o보다 크게 저렴</cite>.
- 피드백 1건(입력 1~2천 + 출력 5백~1천 토큰) ≈ **$0.003~0.004(1원대)**. 초기엔 <cite index="78-1">신규 GCP 계정 90일 $300 크레딧</cite>으로 덮임.

**통제 장치:**
1. **피드백 캐싱**: 같은 세션·같은 약점 조합엔 재생성 없이 저장본 재사용.
2. **rate limit**: 사용자당 분석/피드백 빈도 제한(ADR-007 연결).
3. **유사도 임계값 스킵**: 검색된 청크 최고 유사도가 임계값 미만이면 **LLM 호출 자체를 건너뛰고 "근거 있는 조언 없음" 반환** → 비용 + 할루시네이션 동시 방어.
4. **prefix 캐싱**: <cite index="78-1">컨텍스트 캐싱은 반복 입력에서 최대 90% 절감, 캐시 읽기는 기본 입력가의 약 10%</cite>. 반복되는 시스템 지시·인용 규칙 prefix에 적용.

---

## 트레이드오프 (감수하는 것)

- 임베딩(OpenAI) + 생성(Gemini) → **벤더 2개**. 임베딩 데이터가 외부로 나감. → best-of-breed + 추상화로 흡수, KB가 비민감.
- Vertex는 AI Studio보다 초기 설정(API 활성화·서비스 계정·리전)이 한 단계 더. → 그게 곧 GCP 운영 경험.
- 모델 라인업 변동성. → 모델 문자열을 설정값으로 빼고 추상화 뒤에 둬 ADR 불변.

## 한 줄 요약 (면접용)

> "임베딩과 생성은 독립적이라 best-of-breed로 골랐다 — 임베딩은 self-host 부담 없는 OpenAI large(+한국어 보강용 하이브리드 검색), 생성은 GCP 정합성을 위해 Vertex의 Gemini Flash. 둘 다 provider 추상화 뒤에 두고 모델 문자열을 설정값으로 빼 라인업 변화에 대응했다. 비용은 캐싱·rate limit·유사도 임계값 스킵으로 통제하되, 애초에 피드백 1건이 1원대라 통제의 핵심은 비용보다 할루시네이션 방어였다."
