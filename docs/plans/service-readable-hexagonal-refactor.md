# Plan — Service-readable Hexagonal Refactor

> Status: **IMPLEMENTED (Phase 1-3)** — 2026-06-29 적용 완료.
> Date: 2026-06-29 · Supersedes: `auth-hybrid-hexagonal-refactor.md`
> Scope: NestJS API(`src/**`)의 모듈 구조와 읽기 흐름을 **"가벼운 헥사고날 + service 중심"**으로 재정렬한다.
> 불변: 런타임 스택, API URL, 응답 envelope `{ code, message, data }`, DB 스키마, 인증/토큰 회전/CORS 정책, 기능 동작.

---

## 1. 왜 지금 바꾸는가

현재 SingRuler는 NestJS 기본 `controller → service`로 기능이 빠르게 붙어 있고 검증도 통과한다. 다만 **취업용 포트폴리오** 관점에서 두 가지가 걸린다.

### (#1) 도메인 경계가 흐리다 — DB 접근과 비즈니스 로직이 섞임 (증거)

- `auth.service.ts` : `@InjectRepository(User)`, `@InjectRepository(AuthEvent)` 를 직접 들고 `users.findOne / save`, `authEvents.insert` 호출.
- `oauth.service.ts` : `users` / `oauthIdentities` / `authEvents` 3개 repo + Redis + provider 를 한 클래스에서 다룸. race 처리(try/save/refetch)까지 service 안.
- `token.service.ts` : `tokenFamilies` / `authEvents` repo + Redis 키 조작이 회전·재사용 감지 규칙과 섞임.
- `sessions.service.ts` : `@InjectRepository(Session)` 직접 주입 (단, `STORAGE` 포트는 이미 잘 분리됨).
- `trends.service.ts` : `@InjectRepository(SessionMetric)` 직접 주입 + `.createQueryBuilder('metric')` 가 service 안에 노출.

→ "service가 DB 세부사항(TypeORM `findOne where` / `create` / `insert` / QueryBuilder)을 직접 안다"가 공통 문제.

### (#2) private 헬퍼가 너무 잘게 쪼개져 위→아래로 안 읽힘 (증거)

- `oauth.service.ts` 의 private 메서드 **15개**(`consumeState`, `resolveUser`, `findOrCreateVerifiedEmailUser`, `recordAuthEventBestEffort`, `sanitizeReturnTo`, getter 6개, `stateKey`, `randomBase64Url`, `buildCodeChallenge`, `normalizeEmail`, `formatReturnTo`, `toUserResponse`). 한 줄짜리 getter가 흐름을 끊는다.
- 처음 읽는 사람이 `start()` / `callback()` / `login()` 을 "위에서 아래로 한 흐름"으로 못 따라간다.

### 이미 잘 되어 있는 것 (표준으로 삼아 확장)

- `auth/oauth/oauth-provider.port.ts`(`OAUTH_PROVIDER`) + `google-oauth.provider.ts` → 외부 Google API 경계의 **outbound-port/adapter 모범 사례**.
- `storage/storage.port.ts`(`STORAGE`) + `gcs-storage.provider.ts` → 또 다른 모범 포트.
- 응답 포맷은 global interceptor/filter 가 강제 → controller/service 가 `{code,message,data}` 를 직접 안 만든다.

---

## 2. 결론 — 수정 가능하다, 단 "도메인별 얇은 리팩터"로

전체 리라이트가 아니라 외부 의존을 격리하고 유스케이스 흐름은 service에 남기는 **실용형 절충(light hexagonal)** 으로 진행한다.

```txt
controller   요청/파라미터/body/cookie/guard/HTTP 응답 관심사만
service      유스케이스 흐름을 위→아래로 읽히게. 검증·분기·비즈니스 규칙·트랜잭션 판단
repository   DB 접근만 캡슐화 (구상 클래스). TypeORM 타입을 service로 누수시키지 않음
adapter      Redis/Storage/Queue/OAuth 등 외부 시스템 접근만
port         교체 가능성/외부 경계가 뚜렷할 때만. use case마다 inbound-port는 만들지 않음
```

핵심 제약은 **엄격한 SOLID 준수가 아니라 "내가 빠르게 읽고, 흐름을 설명하고, 안전하게 바꿀 수 있는가"** 다.

### 포트(인터페이스) 경계 정책 — 가장 중요한 규칙

> **포트는 "ADR에 교체 트리거가 명시된 경계"에만 둔다. 그 외(특히 DB·Redis)는 구상 repository/adapter 클래스로만 분리한다.**

근거: `AGENTS.md §5` — "오디오/임베딩/생성/피치추출은 provider·라이브러리 추상화 뒤(교체 트리거 존재)".

| 경계                          | 포트?       | 이유                                                                                     |
| ----------------------------- | ----------- | ---------------------------------------------------------------------------------------- |
| OAuth Provider (외부 API)     | ✅ 포트     | ADR-007, 기존 `OAUTH_PROVIDER` 유지                                                      |
| Object Storage (GCS)          | ✅ 포트     | ADR-006, 기존 `STORAGE` 유지                                                             |
| 오디오 피치추출 (pYIN→CREPE)  | ✅ 포트     | ADR-004 교체 트리거                                                                      |
| 임베딩(OpenAI) / 생성(Gemini) | ✅ 포트     | ADR-008 provider 추상화                                                                  |
| **DB (Postgres/TypeORM)**     | ❌ 포트 X   | ADR-005 고정, 교체 트리거 없음 → 얇은 repository 클래스로만 분리 (포트는 YAGNI, #2 악화) |
| Redis (세션/토큰)             | ❌ 포트 X   | 이미 `RedisService` 래핑, 교체 트리거 없음                                               |
| Queue                         | △ 현행 유지 | `session-jobs.producer.ts` 가 이미 producer 경계, 이번엔 손대지 않음                     |

---

## 3. 좋은 생각인가?

대체로 좋은 생각이다. 포트폴리오 프로젝트라면 특히.

**장점**

- **소유권**: "AI가 짜준 코드"가 아니라 "내가 선호하는 구조로 재정렬한 코드"가 된다.
- **면접 설명**: controller/service/repository 책임을 분명히 말할 수 있다.
- **변경 지점이 보인다**: 쿼리 변경=repository, 흐름 변경=service, HTTP 계약 변경=controller.
- **외부 의존 교체가 쉽다**: Storage/OAuth/RAG provider는 port 경계가 있으면 설명·테스트가 쉽다.

**주의 (이걸 못 지키면 오히려 악화)**

- service에 다 몰면 **God Service**. → 300줄/유스케이스 과다 시 분리 검토.
- repository가 단순 TypeORM wrapper만 되면 **파일 수만 늘고 가치 없음** → 의미 있는 도메인 메서드명으로 노출.
- 모든 메서드에 헥사고날 강제하면 `lecture-4`처럼 파일 폭발, 오히려 읽기 어려움 → **DB는 포트 안 만든다**.
- "SOLID를 어긴다" 자체는 문제 아님. 서비스가 커져 테스트·변경이 어려워지는 게 진짜 문제.

---

## 4. 목표 구조

### 4.1 Auth

```txt
src/auth/
  auth.controller.ts          # request/cookie/origin/response 만
  auth.service.ts             # register/login/refresh/logout/me (위→아래 흐름)
  token.service.ts            # 토큰 발급/회전/폐기 (도메인 규칙)
  password.service.ts         # argon2 (그대로)
  auth-cookie.service.ts      # ← refresh-cookie.util.ts 를 service로 전환
  auth.module.ts

  repository/
    user.repository.ts            # findByEmail / save / findById
    token-family.repository.ts    # createForUser / find / revoke 표현
    auth-event.repository.ts      # recordLogin / recordRegister / recordRotate (best-effort 통합)
    oauth-identity.repository.ts  # race-safe upsert 캡슐화

  ports/      oauth-provider.port.ts      # (이동은 Phase 4, churn 크면 보류)
  adapters/   google-oauth.provider.ts

  dto/  entities/  guards/  strategies/  decorators/
```

### 4.2 Sessions / Trends

```txt
src/sessions/
  sessions.controller.ts
  sessions.service.ts         # createPending/confirmUploaded 흐름 유지
  trends.controller.ts
  trends.service.ts
  sessions.module.ts

  repository/
    session.repository.ts          # save/find/소유 세션 조회
    session-metric.repository.ts    # findTrendRows() ← trends 의 QueryBuilder 이동
    # weakness flag는 현재 Session relation으로만 조회하므로 별도 repository는 보류

  dto/  entities/
```

- Storage(`STORAGE`)·Queue(`session-jobs.producer`)는 외부 경계라 **그대로 유지**.
- 응답 변환 mapper는 **우선 service에 남긴다**. 여러 service에서 반복될 때만 별도 mapper.

### 4.3 Infra / Common (큰 이동 없음)

- `infra/redis/redis.service.ts` : client wrapper로 유지(포트 X).
- `storage/storage.port.ts` : 좋은 포트 예시로 유지.
- `infra/queue/*` : adapter/producer 성격 유지.
- `common/utils/*` : 진짜 전역 순수 함수(`date.util`, `origin.util`)만 남긴다. 도메인 의미 강하면 해당 service로 이동.

---

## 5. 레이어 책임 + 리팩터 규칙

1. 한 커밋은 한 도메인만. 파일 이동과 동작 변경을 한 커밋에 섞지 않는다.
2. controller = HTTP 관심사만(비즈니스 분기·DB 접근 금지).
3. service = 유스케이스 흐름 + 비즈니스 판단. DB는 repository 호출로만 접근.
4. repository = DB 쿼리/persistence 표현만. `FindManyOptions` 등 TypeORM 타입을 service로 누수시키지 않는다(veilio의 누수 지점은 따라하지 않음).
5. 복잡한 QueryBuilder는 service에서 빼 repository로.
6. port는 §2 경계 정책표에 있을 때만 만든다.
7. private helper는 흐름을 가릴 정도로 쪼개지 않는다. 한 줄짜리 getter는 인라인하거나 생성자에서 한 번 읽어 필드로 보관.
8. 응답 mapper는 처음엔 service. 반복될 때만 분리.
9. service가 300줄↑ 또는 유스케이스 과다 시 분리 검토.
10. 모든 phase는 `test/typecheck/lint/build` 통과 후 다음으로.

---

## 6. 단계별 수정 계획 (수직 슬라이스)

### Phase 0 — 현재 동작 고정 (기준선)

리팩터 전 그린 기준선을 박는다. auth/sessions/trends e2e 흐름을 회귀 기준으로 삼는다.

```bash
corepack yarn test
corepack yarn typecheck
corepack yarn lint
corepack yarn build
corepack yarn test:e2e
PYTHONPATH=worker-audio ./.venv-worker-audio/bin/python -m pytest worker-audio/tests -q
```

### Phase 1 — Auth repository 도입

`user/token-family/auth-event/oauth-identity` repository 추가 + `AuthModule` 등록. `AuthService`/`TokenService`가 `Repository<T>` 대신 repository wrapper 주입. `recordAuthEventBestEffort`(현재 3곳 중복)를 `AuthEventRepository`로 흡수.
읽기 목표:

```txt
AuthService.login(): email 정규화 → 사용자 조회 → 비번 검증 → family 생성 → access/refresh 발급 → auth event 기록 → 응답
```

### Phase 2 — Cookie/OAuth 함수형 유틸 정리

`refresh-cookie.util.ts` → `AuthCookieService`(`assert.../set/clear/getRefreshCookie`를 메서드로). `oauth.service.ts` config getter 6개 + `stateKey/randomBase64Url/buildCodeChallenge`를 생성자 필드/인라인으로. **cookie 옵션·SameSite·Secure·Origin 정책 불변.**

### Phase 3 — Sessions repository 도입

`session/session-metric` repository 추가. `SessionsService`의 `Repository<Session>` 제거. `TrendsService`의 QueryBuilder → `SessionMetricRepository.findTrendRows()`.
`WeaknessFlag`는 현재 `SessionRepository` relation으로만 읽히므로 별도 repository를 만들지 않는다. 실제 유스케이스 없이 wrapper만 추가하면 §12의 "파일만 늘고 구조가 더 복잡해짐" 리스크가 된다.
읽기 목표:

```txt
SessionsService.confirmUploaded(): 소유 세션 조회 → 상태 검증 → uploaded 저장 → 분석 job enqueue → 응답
```

### Phase 4 — 파일 배치/이름 정리 (선택, churn 주의)

`auth/oauth/*` 를 `ports/`+`adapters/` 로 분리할지 검토(storage는 flat이라 일관성 trade-off 존재 → §9 미해결). import churn 크면 보류.

### Phase 5 — 포트폴리오 설명 문서

`docs/ARCHITECTURE.md` 또는 `docs/walkthrough/auth-flow-walkthrough.md` 에 `main.ts → app.module → AuthModule → Controller → Service → Repository` 로그인 흐름과 "왜 strict clean이 아니라 light hexagonal인가"를 기록.

각 phase 독립 커밋(commitlint).

---

## 7. 파일별 마이그레이션 매핑 (현재 → 목표)

| 현재                                                    | 목표                                                          |
| ------------------------------------------------------- | ------------------------------------------------------------- |
| `auth.service`의 `users.findOne/save`                   | `UserRepository.findByEmail / save`                           |
| 3곳의 `authEvents.insert` + `recordAuthEventBestEffort` | `AuthEventRepository.recordBestEffort()` 로 통합              |
| `token.service`의 `tokenFamilies.*`                     | `TokenFamilyRepository`                                       |
| `oauth.service`의 `oauthIdentities.*` + race 처리       | `OAuthIdentityRepository`(race-safe upsert), service는 흐름만 |
| `oauth.service` config getter 6개 + 한 줄 헬퍼          | 생성자 필드 + 인라인/상수                                     |
| `refresh-cookie.util.ts`                                | `AuthCookieService`                                           |
| `sessions.service`의 `Repository<Session>`              | `SessionRepository`                                           |
| `trends.service`의 `createQueryBuilder`                 | `SessionMetricRepository.findTrendRows()`                     |

**계약 불변**: 라우트/메서드/상태코드, 응답 바디 형태, 쿠키 동작, 토큰 회전·재사용 감지.

---

## 8. 검증 전략

- **계약 불변 = 증거**: 기존 `*.spec.ts`(auth/oauth/token/password/sessions/trends)와 `test/app.e2e-spec.ts`가 **수정 없이** 통과해야 한다. 깨지면 그 자체가 회귀 신호.
- repository 추가분 단위 테스트(특히 `OAuthIdentityRepository` race-safe upsert).
- 매 phase Phase 0 명령 전부 실제 출력으로 그린 확인 후 진행(`any` 금지 유지).

---

## 9. 하지 않을 것 / 미해결 결정

**범위 밖**: 새 의존성, DB 마이그레이션, API URL/envelope/인증·CORS 정책 변경, use case마다 inbound-port 강제, DB outbound-port 추상화, audio/rag/web 신규 도메인 소급 리팩터(신규 작성 시 본 컨벤션 적용).

**미해결 (Phase 0에서 확정)**:

1. repository 분리 입도: 테이블당 1개 vs 묶음(user+oauth-identity 통합 등).
2. `ports/`+`adapters/` 폴더 분리 vs flat 유지(storage와의 일관성).
3. OAuth state/config를 별도 `OAuthStateService`로 뺄지 vs `OAuthService` 내부 유지.
4. 본 컨벤션을 ADR로 박제할지(아키텍처 정본화).

---

## 10. Acceptance Criteria

- `AuthService`/`SessionsService`/`TrendsService`에서 TypeORM `Repository<T>` 직접 주입 제거.
- controller는 request/response/cookie/guard 외 비즈니스 판단 없음.
- DB 쿼리·QueryBuilder는 repository 파일에 위치.
- Storage/Queue/OAuth/Redis 외부 경계는 port/adapter 또는 명시적 service로 분리.
- 로그인/회원가입/refresh/logout/세션 업로드 URL/업로드 confirm/trends 조회 흐름이 기존과 동일하게 동작.
- §6 Phase 0 명령 전부 통과.

---

## 11. 좋은 service 읽기 느낌 (목표 예시)

```ts
async login(dto: LoginDto, context: AuthRequestContext): Promise<AuthTokenResponse> {
  const email = dto.email.trim().toLowerCase();
  const user = await this.userRepository.findByEmail(email);

  if (user === null || user.passwordHash === null) {
    throw new UnauthorizedException('Invalid email or password');
  }

  const passwordMatches = await this.passwordService.verify(user.passwordHash, dto.password);
  if (!passwordMatches) {
    throw new UnauthorizedException('Invalid email or password');
  }

  const family = await this.tokenFamilyRepository.createForUser(user.id);
  const accessToken = await this.tokenService.issueAccess(user);
  const refreshToken = await this.tokenService.issueRefresh(user.id, family.id);

  await this.authEventRepository.recordLogin({
    familyId: family.id,
    ip: context.ip,
    userAgent: context.userAgent,
    userId: user.id,
  });

  return {
    accessToken,
    refreshExpiresAt: refreshToken.expiresAt,
    refreshToken: refreshToken.rawToken,
    user: this.toUserResponse(user),
  };
}
```

작은 함수를 타고 들어가지 않아도 로그인 흐름이 한 번에 보이는 것이 목표.

---

## 12. 리스크

| 리스크                             | 심각도 | 완화                                                              |
| ---------------------------------- | ------ | ----------------------------------------------------------------- |
| 파일만 늘고 구조가 더 복잡해짐     | HIGH   | repository/port 추가는 "외부 의존 격리" 가치 있을 때만(§2 정책표) |
| service가 너무 커짐(God Service)   | HIGH   | 300줄↑ 시 유스케이스 단위 분리 검토                               |
| 리팩터 중 토큰 회전/CORS 쿠키 깨짐 | HIGH   | auth e2e + cookie/CORS spec을 phase마다 실행                      |
| 진행 중 OAuth 변경과 충돌          | MED    | 작업트리 상태 먼저 확인 후, OAuth 정리 뒤 auth 리팩터 시작        |
| 엄격 헥사고날↔실용 구조가 애매해짐 | MED    | "port는 §2 경계에만" 규칙 문서화·준수                             |

---

## 13. 면접에서 말할 수 있는 문장

"처음엔 NestJS 기본 controller-service로 빠르게 기능을 만들었는데, 포트폴리오로 설명하려니 service가 DB·Redis·토큰·응답 변환을 동시에 알고 있었습니다. 전체를 Clean Architecture로 과하게 갈아엎기보다, **외부 의존은 repository/port로 분리하고 유스케이스 흐름은 service에 남기는 light hexagonal**로 재정렬했습니다. 포트는 ADR에 교체 트리거가 있는 경계(OAuth·Storage·오디오·RAG provider)에만 두고, 교체 트리거가 없는 Postgres는 얇은 repository로만 분리했습니다. 순수 SOLID보다는 실용적 절충이지만, 제가 코드를 위에서 아래로 읽고 면접에서 책임 경계를 설명하기 쉬운 구조입니다."
