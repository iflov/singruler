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

## 실제 provider 실행

운영 provider를 확인할 때만 fake를 끄고 OpenAI/Vertex 자격증명을 주입한다. 시크릿 값은 커밋하지 않는다.

```bash
WORKER_RAG_FAKE_PROVIDERS=false \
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
