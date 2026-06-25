# Plan — Week1 Slice: barebones DB → Postgres+pgvector + 인증 1차

> Status: **PENDING APPROVAL** (consensus 통과: Architect 1라운드 + Critic APPROVE)
> Scope: ROADMAP Week 1 의 두 항목 — (1) MariaDB→Postgres+pgvector 교체, (2) 인증 1차(이메일/비번 + argon2id + JWT access + refresh 회전).

## RALPLAN-DR Summary

### Principles

1. 얇은 수직 슬라이스: 끝까지 동작(register→login→refresh→me→logout)하는 최소 경로 우선.
2. ADR 준수: ADR-005(Postgres self-host, Redis 2분리), ADR-007(argon2id, JWT access + opaque refresh 회전+재사용탐지, 하이브리드 저장).
3. 추상화 뒤로: 해싱/토큰을 provider 형태로 감싸 교체 트리거 대비.
4. 응답 포맷 강제: 핸들러는 data만 반환, interceptor/filter가 `{code,message,data}` 보장.
5. 최소 변경: 요청 외 리팩터링 금지, 기존 cache/bull redis 흐름 보존.

### Decision Drivers (top 3)

1. 인증 refresh 회전이 redis-session에 의존 → DB 교체와 redis-session 도입이 이 슬라이스의 전제.
2. pgvector 확장은 지금 검증해 둬야 Week3 RAG에서 리스크 없음(extension 생성 권한 확인).
3. 비용·학습: self-host 유지, 매니지드 없음.

### Viable Options

**O1 — redis-session 도입(권장)**: refresh 토큰 + **캐시**를 redis-session에 둔다(ADR-005 결정2: redis-session = 세션/토큰 **+ 캐시**). 기존 `redis` 인스턴스는 큐 전용으로 정리(후속에서 redis-queue로 명명). ADR-005 정합, 격리 확보.

- pros: ADR 정합, 장애 격리, Week2 큐 분리와 충돌 없음, 토큰 저장 위치 1회 확정.
- cons: 연결/설정 +1, docker-compose 서비스 +1, cache 연결 이전 1회.

**O2 — 기존 단일 redis 재사용**: refresh를 기존 redis에 `sess:` prefix로 저장, redis 분리는 Week2로 미룸.

- pros: 변경 최소, 가장 빠름. 슬라이스 동작엔 충분.
- cons: 후속에 토큰 저장 위치 재이동 부채. 프로덕션 토폴로지는 ADR-005와 갈림(개발용 staging).

**선택: O1, 구현은 기존 `RedisService` 클래스를 파라미터화해 2-인스턴스로.** ADR-005가 redis-session=세션+캐시로 명시하므로 캐시도 redis-session으로 옮긴다. 단, 현 `RedisService` 생성자는 `REDIS_ENABLED` + `buildRedisOptions(configService)`를 **하드코딩**하므로(`redis.service.ts:12-14`) 단순 2번째 인스턴스화로는 여전히 queue redis에 붙는다 → **생성자를 `(options: RedisOptions, enabled: boolean)` 주입형으로 리팩터**하고 `RedisModule`에서 `useFactory`로 queue/session 두 provider를 등록한다. 이는 "최소 변경" 가드레일을 일부 양보하는 의식적 결정(아래 ADR §Consequences 기록)이며, 깨지는 기존 참조(`redis.health-indicator.ts:22`의 클래스 토큰 주입, `redis.service.spec.ts`, `redis.config.spec.ts`)도 함께 갱신한다.

---

## A. DB 교체 (MariaDB → Postgres 16 + pgvector)

### 바꿀 파일 / 함수

1. **`package.json`** (deps)
   - 추가: `pg`, `argon2`, `@nestjs/jwt`, `@nestjs/passport`, `passport`, `passport-jwt`, `cookie-parser`; dev: `@types/passport-jwt`, `@types/cookie-parser`.
   - 제거: `mysql2`(mariadb 드라이버 의존). `sql.js`/`sqljs`는 단위테스트용 유지.

2. **`src/config/database.config.ts`**
   - `type SupportedDbType = 'postgres' | 'sqljs'` (mariadb 제거).
   - `buildTypeOrmOptions()`: 기본 `DB_TYPE='postgres'`, `type:'postgres'`, 기본 포트 `5432`. sqljs 분기 유지.
   - `buildDataSourceOptionsFromEnv()`: 동일하게 postgres/5432로.

3. **`src/config/env.validation.ts`** (Joi 스키마)
   - `DB_TYPE`: `valid('postgres','sqljs').default('postgres')`.
   - `DB_PORT`: `.default(5432)`, `DOCKER_DB_HOST`: `.default('postgres')`.
   - `MARIADB_HOST_PORT`→`POSTGRES_HOST_PORT.default(5432)`, `MARIADB_ROOT_PASSWORD` 제거.
   - 인증 키 추가: `JWT_ACCESS_SECRET`(required), `JWT_ACCESS_TTL`(default `'900s'`), `JWT_REFRESH_TTL_DAYS`(default 14), `REFRESH_COOKIE_NAME`(default `'rt'`).
   - redis-session 키 추가: `SESSION_REDIS_ENABLED`(default true), `SESSION_REDIS_HOST`(default localhost), `DOCKER_SESSION_REDIS_HOST`(default `'redis-session'`), `SESSION_REDIS_PORT`(default 6379, **컨테이너 내부 포트**), `SESSION_REDIS_HOST_PORT`(default 6380, 호스트 노출), `SESSION_REDIS_PASSWORD`(allow ''), `SESSION_REDIS_KEY_PREFIX`(default `'sess:'`). 기존 `REDIS_*`는 **queue 인스턴스로 유지**(명칭만 후속 redis-queue).

   redis 함수 분리(`redis.config.ts`): 기존 `buildRedisUrl`/`buildRedisOptions`(queue)는 그대로 두고 **`buildSessionRedisUrl()`/`buildSessionRedisOptions()` 신규 추가**(`SESSION_REDIS_*` 읽음). 캐시는 `cache.config.ts:24-30`을 편집해 `buildSessionRedisUrl` + `SESSION_REDIS_KEY_PREFIX` + `SESSION_REDIS_ENABLED`를 소비(queue/bull은 `REDIS_*` 유지 → ADR-005 분리 보존). `cache.config.spec.ts`도 갱신.

4. **`docker-compose.yml`**
   - `mariadb` 서비스 → `postgres`: `image: pgvector/pgvector:pg16`, env `POSTGRES_USER/POSTGRES_PASSWORD/POSTGRES_DB`, `healthcheck: pg_isready -U $POSTGRES_USER`, volume `postgres-data:/var/lib/postgresql/data`, port `${POSTGRES_HOST_PORT:-5432}:5432`.
   - `app.depends_on.postgres.condition: service_healthy`, app env DB\_\* → postgres host(5432) + 인증/세션 env 주입.
   - `redis-session` 서비스 추가(`redis:7.4-alpine`, 포트 6380→6379). 기존 `redis`는 그대로(cache/bull; 주석으로 "후속: redis-queue로 명명").
   - `volumes:` `mariadb-data` → `postgres-data`.

5. **`.env.example`** — DB 섹션 Postgres로 치환, JWT/세션-redis 섹션 신규(주석 포함).

6. **`src/config/typeorm-data-source.ts`** — 변경 없음(위 함수 위임). 동작만 재확인.

7. **신규 마이그레이션 `src/database/migrations/<ts>-InitAuth.ts`**
   - `up()`: `CREATE EXTENSION IF NOT EXISTS vector;` + **`CREATE EXTENSION IF NOT EXISTS pgcrypto;`**(`gen_random_uuid()` 의존) + `users`, `token_families`, `auth_events` 테이블 생성(아래 B). `down()`: 역순 drop.
   - kb_chunks(벡터 컬럼)는 Week3로 보류 — extension만 지금 검증.

8. **갱신 필요한 기존 spec(전부 빨개짐)**: `database.config.spec.ts`(mariadb→postgres/5432), `env.validation.spec.ts`(`DB_TYPE`/`MARIADB_*` 기본값), `cache.config.spec.ts`(session redis로 이전), `redis.config.spec.ts`(session 함수 추가), `redis.service.spec.ts`(생성자 시그니처 변경).

---

## B. 인증 1차 (신규 `src/auth/`)

### 엔티티 (ADR-007 §3) — **DDL↔엔티티 명명 계약**

`synchronize:false`이므로 손수 쓴 마이그레이션 DDL과 엔티티 컬럼이 정확히 일치해야 함(드리프트 = 런타임 깨짐). **컬럼은 snake_case 고정**, 엔티티는 `@Column({ name: 'password_hash' })` 식 명시 매핑.

- `entities/user.entity.ts` — `User`: `id(uuid pk, default gen_random_uuid())`, `email(unique)`, `password_hash(nullable)`, `created_at`, `updated_at`.
- `entities/token-family.entity.ts` — `TokenFamily`: `id(uuid)`, `user_id`, `created_at`, `revoked_at(null)`, `revoke_reason(null)`.
- `entities/auth-event.entity.ts` — `AuthEvent`: `id`, `user_id`, `type('login'|'rotate'|'revoke'|'register')`, `ip`, `user_agent`, `family_id`, `created_at`.
- 마이그레이션은 `migration:generate`가 아닌 손수 작성(같은 트랜잭션에 `CREATE EXTENSION vector` + `pgcrypto` 포함). 작성 후 **부팅 + 실제 register insert 1회**로 DDL↔엔티티 일치 검증.

### 서비스 / 함수

- `password.service.ts` — `hash(plain)`, `verify(hash, plain)` (argon2id; 추상화로 교체 가능).
- **redis-session 접근 = 파라미터화된 `RedisService` 2번째 인스턴스.** `RedisService` 생성자를 `(options, enabled)` 주입형으로 리팩터(현 하드코딩 제거). `RedisModule`(현 `@Global`)에서 `useFactory`로 ① queue용(기본 토큰, `buildRedisOptions`/`REDIS_ENABLED`) ② session용(토큰 `SESSION_REDIS`, `buildSessionRedisOptions`/`SESSION_REDIS_ENABLED`) 두 provider 등록·export. `redis.health-indicator.ts`(클래스 토큰 주입)·`redis.service.spec.ts`·`redis.config.spec.ts` 갱신. token.service는 `@Inject('SESSION_REDIS')`로 주입받아 기존 `sAdd/sMembers/del/set/get/expire/delByPrefix` 사용.
- `token.service.ts`
  - `issueAccess(user)`: HS256 JWT, `JWT_ACCESS_TTL`. **`JwtModule.registerAsync` + ConfigService 주입**(secret이 Joi required라 static register 금지 — env 검증 전 읽힘).
  - `issueRefresh(userId, familyId)`: opaque 랜덤(crypto), `refresh:{tokenId}`→`{userId,familyId,rotatedFrom,exp}` 저장(TTL=refresh 수명), `family:{familyId}` set에 tokenId 추가.
  - `rotate(rawRefresh)`: 조회→없거나 used면 **재사용 탐지** → `revokeFamily()` + 401. 정상이면 새 토큰 발급, 이전 used 표시.
  - `revokeFamily(familyId, reason)`: **교차저장 쓰기 순서 = Postgres 감사 우선 → redis 변경.** 먼저 `token_families.revoked_at`/`auth_events` 기록(내구 기록이 보안상태보다 뒤처지지 않게), 그 다음 family set의 모든 refresh key 삭제. redis del 누락 시에도 refresh TTL이 백스톱(최종 만료 보장).
- `auth.service.ts` — `register(dto)`(중복 이메일 409, argon2 해시, user+family 생성), `login(dto)`(verify, family 생성, access+refresh 발급), `refresh(raw)`(token.rotate 위임), `logout(raw)`(family 폐기), `me(userId)`.
  - **`auth_events` 기록 정책**: register/login의 감사 insert 실패는 요청을 막지 않음(로그만, best-effort) — 단 revoke 경로의 감사 기록은 보안 상태이므로 실패 시 에러 전파(위 revoke 순서 참조).

### 컨트롤러 / DTO / 가드

- `auth.controller.ts` (`/v1/auth`): `POST register`, `POST login`, `POST refresh`, `POST logout`, `GET /v1/me`(가드).
  - login/refresh는 `@Res({passthrough:true})`로 httpOnly·SameSite·Secure(prod 한정) 쿠키 set; 응답 본문은 `{accessToken,user}`만 → interceptor가 래핑.
  - **refresh/logout는 body DTO 없음** — refresh 토큰을 `req.cookies[REFRESH_COOKIE_NAME]`에서 직접 읽는다(전역 `ValidationPipe whitelist/forbidNonWhitelisted`와 충돌 회피). cookie-parser 필수.
- `dto/register.dto.ts`, `dto/login.dto.ts` — class-validator(email, 비번 최소길이). 전 필드 데코레이터 필수(whitelist가 미데코 필드 strip).
- `strategies/jwt.strategy.ts`(passport-jwt): 생성자에 `ConfigService` 주입, `secretOrKey: config.get('JWT_ACCESS_SECRET')`, `jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken()`. `validate(payload)` → user id 반환. (JwtModule 설정과 별개로 strategy가 자체 secret 보유.)
- `guards/jwt-auth.guard.ts` + `decorators/current-user.decorator.ts`.
- `auth.module.ts` — `TypeOrmModule.forFeature([User,TokenFamily,AuthEvent])`(runtime `autoLoadEntities:true`라 forFeature가 등록 책임), `JwtModule.registerAsync`(ConfigService), providers/exports.

### 배선

- `src/app.module.ts` — imports에 `AuthModule` 추가.
- `src/app.setup.ts` — `app.use(cookieParser())` 추가(refresh 쿠키 파싱).

---

## 작업 순서

1. deps 설치(`yarn add ...`), typecheck 베이스 확인.
2. DB config 스왑(2~6) + `.env.example`/`.env` 갱신.
3. `docker compose up -d postgres redis-session` → `psql \dx`로 vector 확장 확인.
4. InitAuth 마이그레이션 작성 → `migration:run` 성공 확인.
5. session-redis + token.service + password.service.
6. auth entities → service → controller → dto.
7. jwt strategy/guard/current-user → AuthModule → app.module/app.setup 배선.
8. 단위테스트(password, token 회전/재사용) + e2e(register→login→me→refresh→reuse 401→logout) + 응답포맷 계약.
9. `yarn typecheck && yarn lint && yarn test && yarn test:e2e` 실제 출력으로 확인.
10. docker compose 전체 기동 후 curl 스모크(로그인→/me).

## 리스크 / 완화

- **CREATE EXTENSION 권한**: 로컬 postgres superuser라 OK. GKE에선 init 시 확장 선설치 필요 → ADR-005 백업/배포 슬라이스에서 처리(지금은 주석).
- **synchronize:false**: 스키마는 마이그레이션에만 의존 → entity 추가 시 마이그레이션 누락 주의.
- **mysql2 제거 파급**: mariadb 드라이버 외 참조 없음 확인 후 제거.
- **Secure 쿠키 @ http localhost**: `Secure`는 `NODE_ENV==='production'`에서만 → 로컬 개발 차단 방지.
- **argon2 네이티브 빌드(Docker)**: prebuilt 바이너리 사용, slim 이미지면 빌드툴 필요 가능 → Dockerfile 확인.
- **redis-session 오설정**: refresh가 cache(휘발 namespace)에 섞이면 보안/유실 → 연결·prefix 분리 테스트.
- **재사용 탐지 레이스(intra-redis)**: 단순 단일 회전으로 한정, family set 원자성은 Lua 미사용(슬라이스 범위 밖, 주석).
- **교차저장 일관성(redis↔Postgres)**: 트랜잭션 불가. revoke는 **Postgres-우선 → redis** 순서 고정, refresh TTL을 백스톱으로. 검증에 "redis 중단 중 rotate" 실패경로 테스트 1개 포함.
- **기존 spec 파손**: `database.config.spec.ts` + `env.validation.spec.ts` + `cache.config.spec.ts` + `redis.config.spec.ts` + `redis.service.spec.ts` + e2e 갱신 필요(§A.8 목록 정본).
- **추상화 중복**: 신규 redis wrapper 만들지 말 것 — 기존 `RedisService` 2번째 인스턴스로 해결.

## 검증 방법

- DB: `docker compose exec postgres psql -U app -d app -c '\dx'` → `vector` 노출; `migration:run` 성공 로그.
- 단위(DB 불필요, redis/repo 모킹, sqljs/no-DB): 해시≠평문 & verify T/F; 회전 시 신규 발급+이전 무효; 재사용 시 family 폐기; redis 중단 중 rotate 실패경로.
- **e2e/통합은 dockerized Postgres 대상**(마이그레이션의 `CREATE EXTENSION`·`gen_random_uuid`는 sqljs에서 불가) — e2e jest 환경에서 `DB_TYPE=postgres` + 테스트 DB 기동. supertest: register 201 → login(access+쿠키) → `GET /v1/me` 200 → refresh 회전 → 옛 refresh 재사용 401 + family revoked → logout 후 refresh 401.
- 계약: 모든 응답 `{code,message,data}` 형태.
- 전부 실제 실행 출력 첨부 후 "통과" 선언.

## ADR (이 슬라이스)

- **Decision**: DB를 Postgres16+pgvector로 교체하고 인증 1차를 직접 구현(argon2id + JWT access + opaque refresh 회전, redis-session 저장 + Postgres 감사).
- **Drivers**: ADR-005/007 정합, refresh 회전의 redis-session 의존, pgvector 조기 검증.
- **Alternatives**: 단일 redis 재사용(O2) — ADR 위반·부채로 비채택.
- **Consequences**: docker 서비스/env 증가; 마이그레이션 기반 스키마 운영; `RedisService` 생성자 파라미터화(최소변경 가드레일 일부 양보 — 단일 추상화 유지를 위한 의식적 결정)로 health-indicator/spec 갱신; 캐시가 redis-session으로 이전.
- **Follow-ups**: redis-queue Streams 분리(업로드 슬라이스), kb_chunks 벡터 테이블(Week3), OAuth2.1/oauth_identities(Week3), GKE extension 선설치/백업 CronJob.
