# RAG 평가·지연·비용 기록

기준일: 2026-07-13

## 현재 평가 결과

| 검증 항목                   |                                                       결과 | 증거/한계                                                                      |
| --------------------------- | ---------------------------------------------------------: | ------------------------------------------------------------------------------ |
| 유사도 gate 경계            |                     `0.29`는 차단, `0.30` 이상은 생성 경로 | `worker-rag/tests/test_pipeline.py`, `test_search.py`                          |
| citation hallucination 차단 |                      검색 결과 밖 chunk id는 저장하지 않음 | `test_citation_gate_downgrades_hallucinated_chunk_ids`                         |
| 유효 citation 저장          |                             검색 결과와 교집합인 id만 저장 | `test_valid_citations_are_intersected_and_stored_grounded`                     |
| 동일 flags 캐시             |               force가 아니면 기존 grounded feedback 재사용 | `test_cached_feedback_reuses_existing_grounded_result_without_llm`             |
| demo KB coverage            |                             4 documents / 4 chunks reindex | 자체 작성 `kb/*.md`, Compose Postgres 확인                                     |
| Compose feedback smoke      |                  `grounded`, citation `range-expansion.md` | fake provider + 실제 Redis/Postgres worker 흐름                                |
| 수직 흐름 negative gate     |             약점이 없는 세션은 `no_evidence`, citation 0개 | Signed upload → audio worker → RAG worker 실제 Compose 흐름                    |
| 수직 흐름 grounded gate     | `narrow_range` → `grounded`, citation `range-expansion.md` | 3초 440 Hz 합성 음원, 브라우저 결과 화면 렌더링 확인                           |
| 공개 GKE 수직 E2E           |            13초, `grounded`, citation `range-expansion.md` | register → login → GCS PUT → confirm → audio 분석 → feedback queue/worker → DB |
| 공개 queue drain            |                     두 consumer group pending `0`, lag `0` | `analysis:jobs/audio-workers`, `feedback:jobs/rag-workers`                     |
| worker-rag test suite       |                                       29 passed, 4 skipped | skip 4개는 실제 Postgres 연결 조건                                             |

기존 3개 결정적 fixture 결과는 [week3-rag-threshold-eval.md](week3-rag-threshold-eval.md)에 있다. 이는 실제 사용자 KB Recall 평가가 아니라 gate와 실패 정책을 잠그는 회귀 평가다.

## 지연시간

동일 프로세스에서 fake embedding, in-memory store, fake generation으로 grounded pipeline을 1,000회 실행했다. 공개 GKE 수직 E2E도 deterministic fake embedding/generation provider를 사용했다.

| 구간                   |        p50 |        p95 |        p99 |      max |
| ---------------------- | ---------: | ---------: | ---------: | -------: |
| RAG orchestration only |   0.114 ms |   0.126 ms |   0.143 ms | 0.200 ms |
| 공개 전체 수직 E2E     | 측정 안 함 | 측정 안 함 | 측정 안 함 |     13초 |

13초는 회원가입부터 citation 확인까지 한 번 실행한 전체 wall time이며 RAG provider latency나 백분위가 아니다. Python 회귀 수치는 Postgres, OpenAI, Vertex, 네트워크 지연을 포함하지 않는다. 외부 provider p50/p95는 아직 측정하지 않았고, live credential 승인 후 embedding, vector/trigram query, generation, end-to-end를 각각 계측해야 한다.

## 비용

로컬과 공개 GKE 검증 모두 deterministic fake provider만 사용했으므로 실제 외부 모델 비용은 **$0**이다. DB의 모델 필드가 `gemini-2.5-flash`여도 이번 E2E에서 Gemini가 호출됐다는 뜻은 아니다. 운영 예상은 호출량을 꾸미지 않고 아래 산식으로 관리한다.

- OpenAI `text-embedding-3-large`: 입력 100만 token당 **$0.13**.
- Vertex AI `gemini-2.5-flash` Standard: 입력 100만 token당 **$0.30**, 출력 100만 token당 **$2.50**.
- 예시 budget envelope: query embedding 100 tokens + 생성 입력 1,500 tokens + 생성 출력 300 tokens라면 약 **$0.001213/피드백**이다.
  - embedding: `100 / 1,000,000 × $0.13 = $0.000013`
  - generation input: `1,500 / 1,000,000 × $0.30 = $0.000450`
  - generation output: `300 / 1,000,000 × $2.50 = $0.000750`

가격 출처:

- [OpenAI text-embedding-3-large](https://developers.openai.com/api/docs/models/text-embedding-3-large)
- [Google Cloud generative AI pricing](https://cloud.google.com/vertex-ai/generative-ai/pricing)

예시값은 실제 billing 측정치가 아니다. OpenAI/Vertex key의 안전한 주입이 승인된 뒤 provider 응답의 token usage와 요청별 wall time을 로그/메트릭으로 보존해야 실제 호출당 비용을 확정할 수 있다.

## 공개 E2E 해석 범위

- 증명한 것: 공개 HTTPS web/API, 실제 GCS PUT, Redis Streams 두 worker, Postgres 저장, RAG gate와 citation 저장이 하나의 배포 환경에서 연결된다.
- 증명하지 않은 것: OpenAI embedding 품질, Gemini 생성 품질, 외부 provider 지연·token usage·billing.
- 따라서 현재 결과는 **배포·오케스트레이션 검증**이지 **live 모델 품질 평가**가 아니다.

## 다음 운영 평가 gate

1. 데모 KB query → expected document fixture를 만들고 Recall@4를 기록한다.
2. 관련 query와 무관 query를 분리해 false no-evidence와 false grounded 비율을 기록한다.
3. 최소 30회 live 호출에서 embedding/search/generation/end-to-end p50/p95를 측정한다.
4. input/output token과 모델 가격 기준일을 함께 저장한다.
5. threshold 변경은 위 결과와 테스트를 함께 갱신할 때만 허용한다.
