# worker-rag

`feedback:jobs`를 소비해 약점 플래그를 KB에서 검색하고, 출처가 검증된 피드백을 Postgres에 저장하는 Redis Streams 워커다.

## 로컬 Compose 실행

로컬 기본값은 외부 API 비용과 자격증명 없이 전체 흐름을 확인할 수 있는 결정적 fake provider다. 자체 작성 demo KB는 저장소의 `kb/`에 있으며 컨테이너의 `/app/kb`에 read-only로 마운트된다.

```bash
docker compose up -d --build postgres redis redis-session fake-gcs-server app worker-audio worker-rag
docker compose run --rm worker-rag python -c "from worker_rag.config import load_config; from worker_rag.reindex import run; print(run(load_config()))"
docker compose exec postgres psql -U app -d app -c "SELECT source_path, title FROM kb_documents ORDER BY source_path;"
```

`app`, `worker-audio`, `worker-rag`는 one-shot `migrate` 서비스가 모든 TypeORM migration을 성공한 뒤 시작하므로 빈 Postgres volume에서도 같은 순서로 재현된다.

API에서 분석 완료 세션에 `POST /v1/sessions/:id/feedback`을 호출하면 상시 실행 중인 `worker-rag`가 잡을 처리한다.

```bash
curl -X POST "http://localhost:3000/v1/sessions/${SESSION_ID}/feedback" \
  -H "Authorization: Bearer ${ACCESS_TOKEN}" \
  -H 'Content-Type: application/json' \
  -d '{"force":true}'

docker compose logs --tail=50 worker-rag

curl "http://localhost:3000/v1/sessions/${SESSION_ID}/feedback" \
  -H "Authorization: Bearer ${ACCESS_TOKEN}"
```

fake embedding은 공유 weakness tag를 결정적으로 같은 벡터 공간에 배치한다. 따라서 demo KB를 reindex한 뒤 기본 `SIMILARITY_THRESHOLD=0.30`에서도 관련 문서가 검색되고 fake generation이 검색된 chunk id를 citation으로 반환한다.

fake 결과는 `fake-hash`와 `fake`라는 모델 이름으로 저장한다. provider를 바꾸면 KB를 다시 색인하고, 다른 모델이 만든 피드백은 재사용하지 않는다.

## 로컬 모델 실행

맥의 [Ollama](https://ollama.com)로 임베딩과 생성을 모두 한다. 외부 API 키가 필요 없다. Gemma 4는 메모리를 약 16.5GB 쓴다.

```bash
ollama serve   # 이미 떠 있으면 생략
ollama pull bge-m3
ollama pull gemma4:26b-a4b-it-qat
```

저장소 루트의 `.env`에 아래 줄을 둔다. 명령 앞에만 붙이거나 `.env`를 `.env.example`로 덮어쓰면 다음 `docker compose up` 때 오류 없이 fake로 돌아간다. 지금 설정은 `docker compose config worker-rag | grep FAKE`로 보고, 만들어진 피드백은 모델 이름이 `fake`인지로 구별한다. 예전 `.env.example`에서 복사한 `EMBEDDING_MODEL`, `EMBEDDING_DIM`, `GENERATION_MODEL`, `SIMILARITY_THRESHOLD` 줄이 있으면 지금의 `.env.example` 값으로 바꾼다.

```bash
WORKER_RAG_FAKE_PROVIDERS=false
```

```bash
docker compose up -d --build worker-rag
docker compose run --rm worker-rag python -c "from worker_rag.config import load_config; from worker_rag.reindex import run; print(run(load_config()))"
```

컨테이너는 `http://host.docker.internal:11434`로 Ollama를 부른다. 다른 주소는 `WORKER_RAG_OLLAMA_URL`로 준다. Ollama가 꺼져 있거나 제한 시간을 넘기면 잡은 재시도되고, 한도를 넘으면 `feedback:dlq`로 간다. 모델을 내려받지 않았거나(404) 모델 응답을 끝까지 받았는데 쓸 수 없으면(잘린 JSON 등) 재시도 없이 바로 `feedback:dlq`로 간다.

워커는 아래 설정이면 시작하지 않는다. Compose에서는 컨테이너가 계속 재시작하므로 `docker compose ps`로 확인하고 `docker compose logs worker-rag`의 마지막 줄에서 이유를 본다. 재투입 명령도 같은 설정을 검사한다.

- `EMBEDDING_DIM`이 1024가 아니다. 옛 `.env`의 3072가 남아 있을 때다.
- `OLLAMA_TIMEOUT_S`에 한 잡의 Ollama 호출 수(임베딩과 생성 모두 Ollama면 2)를 곱한 시간이 `XAUTOCLAIM_MIN_IDLE_MS` 이상이다. 기본값은 120초 × 2 < 300초다. Compose에서 `XAUTOCLAIM_MIN_IDLE_MS`는 `worker-audio`도 같은 값을 쓴다.
- Ollama를 쓰는데 `OLLAMA_TIMEOUT_S`가 0 이하이거나 유한한 숫자가 아니다.

DB 마이그레이션 `ResizeKbEmbedding`은 옛 벡터를 비운다. 적용한 뒤에는 위 재색인을 한 번 실행한다. 현재 임베딩 모델의 벡터가 없는 조각이 하나라도 있으면 KB 검색이 필요한 잡은 새 피드백을 만들지 않고 실패로 둔다. 이때 과거 피드백은 그대로 남고, 잡은 약 5분마다 재시도되다가 약 15분 뒤 `feedback:dlq`로 간다. 그 뒤에 재색인했다면 아래 명령으로 다시 넣는다. 워커가 fake로 잘못 떠 있을 때도 같다. KB를 검색하지 않는 두 경우는 색인을 기다리지 않는다. 약점이 없는 세션은 근거 없음으로 저장하며 과거 피드백을 대체하고, `force`가 아닌 요청에 같은 약점 조합과 같은 생성 모델의 저장본이 있으면 그대로 쓴다.

## 실패한 잡 다시 넣기

원인을 고친 뒤 `feedback:dlq`의 잡을 `feedback:jobs`로 되돌린다. ID를 주지 않으면 목록만 보여 주고, `--execute`가 없으면 아무것도 바꾸지 않는다. Redis가 떠 있어야 하고, `--no-deps`는 이 명령이 마이그레이션 같은 다른 서비스를 띄우지 않게 한다.

```bash
docker compose run --rm --no-deps worker-rag python -m worker_rag.dlq
docker compose run --rm --no-deps worker-rag python -m worker_rag.dlq 1767000000000-0
docker compose run --rm --no-deps worker-rag python -m worker_rag.dlq 1767000000000-0 --execute
```

`failedReason`으로 실패의 종류를 알 수 있다.

- `model_not_found` — `ollama pull`로 모델을 받거나 모델 이름을 고친다. 모델이 있는데도 나오면 `WORKER_RAG_OLLAMA_URL`에 `/v1` 같은 경로가 붙었는지 본다.
- `invalid_response` — 모델이 쓸 수 없는 답을 냈다. 같은 설정이면 같은 결과가 나오기 쉬우니 워커 로그를 먼저 본다. `done_reason=length`면 답이 길이 제한에서 잘린 것이다.
- `max_retries_exceeded` — Ollama가 꺼졌거나 재색인이 덜 끝난 경우처럼 재시도 한도를 넘었다.

다시 넣은 잡은 새 ID를 받고 재시도 횟수도 처음부터 센다. 같은 ID를 두 번 실행해도 잡은 한 번만 들어간다.
피드백 작업의 `requestId`는 유지된다. 다시 넣은 작업이 성공하면 같은 요청이
`succeeded`로 바뀐다.

요청 ID가 있는 작업은 성공 상태를 DB에 적은 뒤 ACK하고, 실패 상태를 적은 뒤 DLQ로
옮긴다. DB에 상태를 적을 수 없으면 다음 회수 때까지 pending에 남는다. 이전 형식의
작업은 기존 방식으로 처리한다.

- 넣기 전에 목록 출력을 남겨 둔다. 다시 실패하면 `originalMessageId`가 직전 ID로 바뀌어 처음 ID를 알 수 없다. 목록은 앞의 100건만 보여 준다.
- `type=reindex`가 있으면 먼저 넣고 끝난 뒤 피드백을 넣는다.
- 같은 `sessionId`가 여러 개면 하나만 넣는다. 그 사이 새 피드백이 만들어졌다면 `force=true` 잡이 그것을 덮어쓴다.
- 실행 중 연결이 끊겼는데 다시 실행하면 `not found`가 나올 때는 이미 옮겨졌을 수 있다. 워커 로그에서 그 세션이 처리됐는지 본다.

## 외부 provider 실행

OpenAI와 Vertex는 자격증명과 함께 골라서 쓴다. 시크릿 값은 커밋하지 않는다.

```bash
WORKER_RAG_FAKE_PROVIDERS=false \
EMBEDDING_PROVIDER=openai \
GENERATION_PROVIDER=vertex \
GENERATION_MODEL=... \
OPENAI_API_KEY=... \
VERTEX_PROJECT=... \
VERTEX_LOCATION=us-central1 \
docker compose up -d --build worker-rag
```

`OPENAI_API_KEY`, `VERTEX_PROJECT` 또는 `GOOGLE_CLOUD_PROJECT`, 그리고 필요 시 `VERTEX_LOCATION` 또는 `GOOGLE_CLOUD_LOCATION`이 사용된다.

## 테스트

```bash
cd worker-rag
../.venv-worker-audio/bin/python -m pytest tests -q
cd ..
docker compose config --quiet
```
