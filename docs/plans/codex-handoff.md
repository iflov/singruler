# Codex 핸드오프 — Week1 슬라이스 (DB→Postgres+pgvector + 인증 1차)

> 역할 분담: **Codex = 구현 / Claude Code = 계획 + 검증**.
> repo 루트(`/Users/iflov/dev/SingRuler`)에서 `codex` 실행 후 아래 프롬프트를 붙여넣는다. codex는 같은 디렉토리의 `AGENTS.md`를 자동으로 읽는다. 파일 다수를 수정하므로 파일 쓰기 허용 모드로 둘 것.

---

```text
역할: 너는 이 NestJS(barebones) 프로젝트의 구현 담당이다. 계획·검증은 별도(Claude Code)가 맡았다.
계획은 이미 합의(Architect+Critic APPROVE) 완료됐고, 너는 그 계획을 "정확히" 구현만 한다. 임의 설계 변경 금지.

■ 먼저 읽을 것 (순서대로, 반드시 정독)
1. AGENTS.md                                  ← 운영 규칙 정본(응답포맷·컨벤션·가드레일·테스트)
2. docs/plans/week1-db-pgvector-auth.md       ← 구현 명세 정본. 바꿀 파일/함수/순서/검증이 다 있음
3. docs/adr/ADR-005-data-storage.md           ← Postgres self-host + Redis 2분리 근거
4. docs/adr/ADR-007-authentication.md         ← argon2id, JWT access + opaque refresh 회전/재사용탐지
5. docs/IMPLEMENTATION_KICKOFF.md             ← 착수 맥락

■ 작업 범위 (이 슬라이스만, 그 외 리팩터링 금지)
barebones DB(MariaDB) → Postgres16+pgvector 교체 + 인증 1차(이메일/비번 argon2id, JWT access + redis-session refresh 회전).
플랜의 §A(DB 교체)·§B(인증) "바꿀 파일/함수" 목록과 "작업 순서" 10단계를 그대로 따른다.

■ 절대 지킬 가드레일 (AGENTS.md)
- 응답 포맷 {code, message, data}는 전역 interceptor/filter가 강제. 핸들러는 data만 반환(직접 포맷 만들지 마라).
- 타입 우선, any 금지. 시크릿 하드코딩 금지(.env/Secret만).
- 요청 안 한 리팩터링 금지, 최소 변경. 커밋은 논리 단위 분리(commitlint conventional, 예: feat/chore/test).

■ 구현 시 자주 틀리는 지점 (플랜 합의에서 확정된 사항 — 반드시 준수)
- 마이그레이션에 `CREATE EXTENSION IF NOT EXISTS vector;` + `CREATE EXTENSION IF NOT EXISTS pgcrypto;` 둘 다 (gen_random_uuid 의존).
- DDL ↔ 엔티티 컬럼은 snake_case로 정확히 일치(@Column({name:'password_hash'}) 식). synchronize:false라 드리프트=런타임 깨짐. 작성 후 부팅+register insert 1회로 검증.
- redis-session: 신규 wrapper 만들지 말고 기존 RedisService(src/infra/redis/redis.service.ts) 생성자를 (options, enabled) 주입형으로 리팩터 → RedisModule에서 useFactory로 queue(기본 토큰) + SESSION_REDIS 두 provider 등록. 깨지는 참조(redis.health-indicator.ts, redis.service.spec.ts, redis.config.spec.ts)도 갱신.
- 캐시는 redis-session으로 이전(cache.config.ts). 기존 REDIS_*는 queue/bull용으로 유지(buildSessionRedisUrl/Options 신규 추가).
- JwtStrategy는 ConfigService 주입해 자체 secretOrKey: JWT_ACCESS_SECRET + ExtractJwt.fromAuthHeaderAsBearerToken(). JwtModule은 registerAsync.
- refresh/logout는 body DTO 없이 req.cookies[REFRESH_COOKIE_NAME]에서 읽는다(전역 ValidationPipe whitelist 충돌 회피). app.setup.ts에 cookie-parser 추가.
- Secure 쿠키는 NODE_ENV==='production'에서만. revoke는 Postgres 감사 기록 우선 → redis 변경 순서.

■ 진행 방식
- 한 번에 다 짜지 말고 플랜의 10단계를 단계별로. 각 단계 후 `yarn typecheck` 통과 확인하고 진행.
- "통과했다"는 말만 하지 말고, 매 단계 실제 실행 출력으로 확인.

■ 완료 기준 (전부 실제 출력 첨부)
- `docker compose up -d postgres redis-session` 후 `docker compose exec postgres psql -U app -d app -c '\dx'` → vector, pgcrypto 노출
- `yarn migration:run` 성공 로그
- `yarn typecheck && yarn lint && yarn test && yarn test:e2e` 전부 그린 (e2e는 dockerized Postgres 대상)
- curl 스모크: register → login → GET /v1/me → refresh → 옛 refresh 재사용 401 → logout

■ 끝나면
변경한 파일 목록 + 위 검증 출력 + 빠뜨린/판단 보류한 지점을 요약하고 멈춰라(검증은 Claude Code가 별도로 한다).
막히면 추측으로 고치지 말고 "무엇을 더 측정/확인해야 하는지"를 적어라.
```

---

## Codex 종료 후 — Claude Code 검증 체크리스트

- 플랜 대비 누락/이탈 diff 점검 (특히 pgcrypto, snake_case 드리프트, RedisService 2-provider, revoke 순서)
- `yarn typecheck && lint && test && test:e2e` 재실행 + ADR-005/007 준수
- 응답 포맷 계약 + 인증 e2e 흐름(재사용 탐지 401) 실제 동작
- `test.skip`/스텁/TODO 가짜 완료 패턴 스캔
