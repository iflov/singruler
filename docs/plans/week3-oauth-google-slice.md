# Plan — Week3 Slice: OAuth 2.1 구글 로그인(PKCE) → 자체 토큰 통합

> Status: **DRAFT (pending approval)** — 실행 승인 전까지 코드 변경 없음. 이 문서는 구현 에이전트에 넘기는 정본이다.
> Scope: ADR-007 §1-2)의 "OAuth 2.1 소셜 로그인(Google)" 항목 + PROJECT_SPEC §6 `POST /auth/oauth/google`. **인증/보안 슬라이스 — 보수적·정밀.**
> 선행: 이메일/비밀번호 + JWT access + 회전 refresh(재사용 탐지)는 **이미 구현됨**(`src/auth/*`, 마이그레이션 `InitAuth1782371100000`). 이 슬라이스는 그 위에 OAuth 경로를 **추가**하고 기존 토큰 발급/회전/감사 로직을 **재사용**한다.
> 의존(미존재 → 본 슬라이스가 일부를 끌어들임): cross-site 쿠키/CORS(향후 `week2-frontend-trend-chart-slice.md`), client secret Secret 주입(향후 `infra-terraform-gke-slice.md`). 본 문서는 이 둘과의 **계약 키만** 고정한다.
>
> ⚠️ **오케스트레이터 정합 노트 (교차 계약 C-2 — `docs/plans/README.md` 우선)**: CORS/cross-site 쿠키의 env·헬퍼 **소유자는 `week2-frontend-trend-chart-slice.md`**. 본 문서가 아래 §E에서 신설하려는 `WEB_APP_URL`·`REFRESH_COOKIE_CROSS_SITE`는 **신설 금지** — frontend 슬라이스의 표준 키 **`WEB_ORIGIN`·`COOKIE_SAMESITE`·`COOKIE_SECURE`**와 공유 쿠키 유틸(`src/auth/refresh-cookie.util.ts`)을 **재사용**한다. `app.setup.ts`의 `enableCors`도 중복 호출하지 말고 frontend가 깐 한 곳을 공유. OAuth **고유** 신규 키는 `OAUTH_ALLOWED_RETURN_ORIGINS`·`GOOGLE_OAUTH_*`·`OAUTH_STATE_TTL_SEC`만이며, `returnTo`/CORS origin 기본값은 `WEB_ORIGIN`을 재사용한다. (frontend가 먼저 머지되는 게 정상 순서; 뒤바뀌면 먼저 가는 쪽이 표준 키로 베이스를 깐다.)

## 목표 한 줄

정적 SPA(GCS)가 `POST /v1/auth/oauth/google` 로 OAuth를 **시작**하면 API가 **state + PKCE(S256) + nonce**를 생성해 `redis-session`에 단회용(single-use)으로 저장하고 구글 authorize URL을 돌려준다. 구글 콜백(`GET /v1/auth/oauth/google/callback`)에서 **state 일치·PKCE verifier·ID token(iss/aud/exp/서명/nonce) 검증** 후, 구글 `sub`→`oauth_identities`→`users` 매핑(이메일 충돌 정책 적용)으로 사용자를 연결/생성하고 **기존 `TokenService`로 자체 access/refresh를 발급**(회전·재사용 탐지·`token_families`·`auth_events` 감사 동일 경로)한다. 구글 연동은 **`OAuthProvider` 포트 뒤**(다른 provider 추가 여지)에 둔다. 응답은 전 구간 `{ code, message, data }`.

## RALPLAN-DR Summary

### Principles

1. **기존 토큰 코어 재사용이 1순위**: OAuth는 "사용자를 식별"하는 새 입구일 뿐, 그 다음 access/refresh 발급·회전·재사용 탐지·감사는 `TokenService`/`AuthService` 기존 경로를 **그대로** 탄다. 소셜/로컬 사용자가 동일 세션 체계 공유(ADR-007 §1).
2. **검증 없는 신뢰 0**: state(CSRF)·PKCE(코드 가로채기)·nonce(ID token 재생)·ID token 서명/iss/aud/exp·redirect URI 정확 매칭·returnTo 오픈 리다이렉트 방지 — 6개 검증을 **하나라도 빠지면 거부**. 실패는 사용자 생성/토큰 발급 **이전**에 차단.
3. **이메일 충돌은 보안 결정**: `users_email_unique`가 이미 존재(`InitAuth.ts:17`) → "분리 계정"은 스키마상 불가. **email_verified=true일 때만 기존 계정 자동 연결, 미검증이면 거부**(계정 탈취 방지). 대안 기록(§ADR).
4. **provider 추상화 뒤로**: `OAuthProvider` 포트(authorize URL 생성 / code 교환 / ID token 검증·프로필 추출). 구글 impl만 두고 Apple·Kakao 등은 impl 교체. 테스트는 포트를 **가짜 구현으로 주입**(실 구글 호출 없이 CI 가능).
5. **시크릿은 코드 밖**: client secret은 `.env`(로컬 placeholder)/K8s Secret만. 하드코딩 금지(AGENTS.md §4). 인프라 슬라이스 Secret 키와 정합.

### Decision Drivers (top 3)

1. **회귀 무사고**: 기존 password 로그인/refresh 회전/재사용 탐지 e2e·유닛이 **전부 초록 유지**. OAuth가 토큰 코어를 우회하지 않음을 회귀로 증명.
2. **CSRF/리플레이 방어의 검증 가능성**: state 불일치·만료·재사용, nonce 불일치를 **명시 테스트**로 거부 확인(추상 진술 금지).
3. **cross-site 정합**: 정적 SPA(다른 origin) ↔ API → refresh 쿠키 `SameSite=None; Secure` + CORS `credentials`. 이 슬라이스가 쿠키 정책을 **환경별로** 손대므로 password 경로에도 영향 → 회귀로 보호.

### Viable Options

**O-시작방식 — `POST`가 authorize URL을 JSON으로 반환(채택)** vs 302 직접 리다이렉트(비채택):

- 채택(JSON 반환): SPA가 `data.authorizeUrl`을 받아 `window.location` 으로 top-level 이동. POST에 대한 cross-site 302를 피하고, 응답 포맷 `{code,message,data}` 계약 유지. cons: SPA 한 단계 추가(수용).
- 비채택(302): POST→302 cross-site는 일부 브라우저/포맷 인터셉터와 충돌, 응답 포맷 계약을 깸.

**O-콜백 access 전달 — refresh 쿠키만 세팅 후 SPA가 `/auth/refresh`로 access 수령(채택)** vs URL fragment에 access 실어 리다이렉트(비채택):

- 채택: 콜백은 refresh 쿠키(httpOnly)만 심고 allowlist된 SPA URL로 302. SPA가 마운트 시 `POST /v1/auth/refresh`(기존 엔드포인트)로 access 발급. access가 URL/히스토리/리퍼러에 **안 남음**. 기존 refresh 경로 재사용.
- 비채택(`#access_token=`): 토큰이 브라우저 히스토리·확장프로그램에 노출. 보안상 회피.

**O-ID token 검증 라이브러리 — `google-auth-library`(채택, 신규 의존성·승인 필요)** vs `jose`+수동 JWKS(폴백):

- 채택: 구글 공식. `OAuth2Client.verifyIdToken({ idToken, audience })`가 JWKS 캐싱·iss·exp·서명 일괄 처리. nonce는 페이로드에서 직접 대조. **AGENTS.md §2/§4상 신규 의존성 → 먼저 승인.**
- 폴백: `jose` `createRemoteJWKSet`로 동일 검증 수동 구현(이미 트랜지티브로 있을 수 있음). 의존성 추가 거부 시 채택.

**O-이메일 충돌 정책 — verified-only 자동 연결(채택)** / 항상 거부 후 수동 연결(대안) / 분리 계정(스키마상 불가):

- 채택: `email_verified===true` + 동일 email `users` 존재 → 그 user에 `oauth_identities` 연결. 미검증 → 거부. 신규 email → user 생성(`password_hash` NULL) + identity.
- 대안(항상 거부): 가장 보수적이나 이번 슬라이스에 연결 UI 없음 → UX 최악. §ADR에 기록, 후속 "설정에서 연결" 슬라이스로 승격 가능.

**선택: 시작=POST JSON + 콜백=refresh쿠키→SPA refresh + google-auth-library + verified-only 자동연결.**

---

## 분석/보안 상수 (이 슬라이스에서 고정)

- **OAUTH_PROVIDER = "google"** (`oauth_identities.provider` 값, 포트 식별자).
- **PKCE = S256 고정**(plain 금지, ADR-007 OAuth 2.1 준수). `code_verifier` = `randomBytes(32).base64url`(43자), `code_challenge = base64url(sha256(verifier))`.
- **state** = `randomBytes(32).base64url`. **nonce** = `randomBytes(16).base64url`.
- **state 저장 키** = `oauth:state:{state}` (SESSION_REDIS, keyPrefix `sess:` 자동 부착 → 실제 `sess:oauth:state:{state}`). 값 JSON `{ codeVerifier, nonce, returnTo, createdAt }`. **TTL = OAUTH_STATE_TTL_SEC(기본 600s)**. **단회용**: 콜백에서 get→즉시 del(재사용·리플레이 차단).
- **scope** = `openid email profile`(고정). **response_type=code, access_type 미사용**(refresh를 구글에서 받지 않음 — 우리는 ID token만 필요, 자체 refresh 발급).
- **redirect_uri** = `GOOGLE_OAUTH_REDIRECT_URI` 단일·정확 매칭(구글 콘솔 등록값과 바이트 동일). authorize·token 교환 양쪽 동일 값 사용.
- **returnTo allowlist** = `OAUTH_ALLOWED_RETURN_ORIGINS`(CSV). 콜백 최종 302 목적지는 이 origin들 중 하나여야 함(오픈 리다이렉트 방지). 미일치·미지정 → `WEB_APP_URL` 기본값으로 강제.
- **refresh 쿠키 cross-site**: production(cross-site)에서는 `SameSite=None; Secure`, 로컬/test는 기존 `lax` 유지(None은 Secure=HTTPS 필수라 로컬 http 깨짐). 환경 분기.

## 이메일 충돌 정책 (확정 — 보안 결정, §ADR에도 기록)

콜백에서 구글 프로필 `{ sub, email, email_verified }` 확보 후:

1. `oauth_identities`에 `(provider='google', provider_user_id=sub)` **이미 존재** → 그 `user_id`로 로그인(가장 흔한 경로). 추가 검증 불필요.
2. 미존재 + **`email_verified !== true`** → **거부**(`401`/에러 리다이렉트). 미검증 이메일로는 신규 생성도 연결도 안 함(탈취·스푸핑 방지).
3. 미존재 + `email_verified === true` + 동일 `email` `users` **존재** → 그 user에 `oauth_identities` **연결**(자동 링크). 기존 password 계정과 동일인으로 간주(구글이 이메일 소유 검증함).
4. 미존재 + `email_verified === true` + 동일 email user **없음** → **신규 user 생성**(`password_hash = NULL`) + `oauth_identities` insert.

> 경쟁 조건: 3·4는 `oauth_identities` UNIQUE(provider, provider_user_id) + `users` UNIQUE(email)로 DB가 최종 방어. 동시 콜백 충돌 시 INSERT 위반을 잡아 1번 경로로 재조회(`ON CONFLICT` 또는 catch-and-refetch).

---

## 계약면 (Contract Surface — 전부 동기 필수)

1. **마이그레이션** `AddOauthIdentities`: `oauth_identities` 테이블 + `auth_events` CHECK 확장(아래 6).
2. **엔티티** `src/auth/entities/oauth-identity.entity.ts` ↔ 테이블 컬럼.
3. **포트 인터페이스** `OAuthProvider`(authorize URL / exchange / verify) ↔ 구글 impl ↔ 테스트 fake.
4. **env.validation.ts**(Joi) ↔ `.env.example` ↔ 인프라 Secret 키(`GOOGLE_OAUTH_CLIENT_SECRET` 등).
5. **응답 계약**: 시작/콜백 응답·리다이렉트가 `{code,message,data}`(인터셉터/필터 통과) ↔ e2e 단언.
6. **`auth_events.type` 도메인**: CHECK 제약(`InitAuth.ts:43-44`) ↔ `AuthEventType` 유니온(`auth-event.entity.ts:13`). OAuth 감사용 타입 추가 시 **양쪽 동시** 수정(아래 §A 결정).

→ 바인딩 회귀: `auth_events.type` CHECK ↔ 유니온 불일치, env Joi ↔ provider가 읽는 키 불일치는 부팅/INSERT 시 터지므로 **타입체크 + 부팅 e2e + 명시 단언**으로 차단.

## 변경/추가 파일 · 함수

### A. 스키마 (마이그레이션 — 소스 오브 트루스)

1. **신규 `src/database/migrations/<ts>-AddOauthIdentities.ts`** (ts > `1782373300000`, 즉 `AddPitchMetrics` 이후)
   - `up()`:
     ```sql
     CREATE TABLE oauth_identities (
       id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
       user_id uuid NOT NULL,
       provider varchar(32) NOT NULL,
       provider_user_id varchar(255) NOT NULL,
       email varchar(320),
       created_at timestamptz NOT NULL DEFAULT now(),
       CONSTRAINT fk_oauth_identities_user
         FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
       CONSTRAINT oauth_identities_provider_user_unique UNIQUE (provider, provider_user_id)
     );
     CREATE INDEX idx_oauth_identities_user_id ON oauth_identities (user_id);
     ```
   - **`auth_events.type` CHECK 확장**(계약면 6): 기존 제약 DROP 후 `('login','rotate','revoke','register','oauth_login')` 로 재생성. (OAuth 토큰 발급을 `'login'`으로 재사용해도 되지만, 감사 분리를 위해 **`'oauth_login'` 추가** 권장. 신규 user 생성은 기존 `'register'` 재사용 → CHECK에 `oauth_register` 불필요.)
   - `down()`: CHECK 원복 + `DROP TABLE oauth_identities`(인덱스 동반). **InitAuth 불변 — 전진 마이그레이션만.**
   - **배포 순서 계약**: 마이그레이션이 **API 신버전 배포보다 먼저** 적용(미적용 환경에서 OAuth INSERT 실패 방지). CD/문서 명시.

### B. 엔티티

2. **신규 `src/auth/entities/oauth-identity.entity.ts`** — `@Entity('oauth_identities')`, 컬럼: `id`, `userId`(`user_id`), `provider`, `providerUserId`(`provider_user_id`), `email`(nullable), `createdAt`. snake↔camel 매핑, `@ManyToOne(()=>User, onDelete:'CASCADE')`.
3. **`src/auth/entities/auth-event.entity.ts`** — `AuthEventType`에 `'oauth_login'` 추가(계약면 6, 마이그레이션 CHECK와 동기).

### C. provider 포트 + 구글 impl

4. **신규 `src/auth/oauth/oauth-provider.port.ts`** — 토큰/인터페이스:
   - `OAUTH_PROVIDER` injection token + `interface OAuthProvider`:
     - `buildAuthorizationUrl(args: { state; codeChallenge; nonce; redirectUri }): string`
     - `exchangeCode(args: { code; codeVerifier; redirectUri }): Promise<{ idToken: string }>`
     - `verifyAndExtract(args: { idToken; expectedNonce }): Promise<OAuthProfile>` — `OAuthProfile = { providerUserId; email; emailVerified }`. iss/aud/exp/서명/nonce 검증 실패 시 throw.
5. **신규 `src/auth/oauth/google-oauth.provider.ts`** — `GoogleOAuthProvider implements OAuthProvider`:
   - `buildAuthorizationUrl`: `https://accounts.google.com/o/oauth2/v2/auth?` + `client_id, redirect_uri, response_type=code, scope=openid email profile, state, code_challenge, code_challenge_method=S256, nonce`.
   - `exchangeCode`: `POST https://oauth2.googleapis.com/token`(form-urlencoded: `code, client_id, client_secret, redirect_uri, grant_type=authorization_code, code_verifier`). `fetch` 또는 `@nestjs/axios`. → `id_token` 반환.
   - `verifyAndExtract`: `google-auth-library` `OAuth2Client.verifyIdToken({ idToken, audience: clientId })` → payload에서 `sub/email/email_verified`. **payload.nonce === expectedNonce** 직접 대조(불일치 throw). (폴백: `jose` createRemoteJWKSet로 동일.)
   - 설정값(`GOOGLE_OAUTH_CLIENT_ID/SECRET/REDIRECT_URI`)은 `ConfigService`로 주입. secret 로그 금지.

### D. 오케스트레이션 서비스 + 컨트롤러

6. **신규 `src/auth/oauth.service.ts`** — `OAuthService`:
   - `start(args: { returnTo?: string }): Promise<{ authorizeUrl: string }>`
     - state/nonce/codeVerifier 생성 → `codeChallenge` 계산 → `returnTo` allowlist 검증(미일치 시 기본값) → `oauth:state:{state}` 저장(SESSION_REDIS, TTL=OAUTH_STATE_TTL_SEC) → `provider.buildAuthorizationUrl(...)`.
   - `callback(args: { code; state; context: AuthRequestContext }): Promise<AuthTokenResponse>`
     - state 조회(get) → **없음/만료 → `UnauthorizedException`(CSRF/만료 거부)** → 즉시 del(단회용).
     - `provider.exchangeCode` → `provider.verifyAndExtract({ idToken, expectedNonce: stored.nonce })`.
     - **이메일 충돌 정책(위 §)** 적용 → `user` 확정(`oauth_identities` 조회/insert, 필요 시 `users` 생성/연결).
     - `family = tokenService.createFamily(user.id)` → `issueAccess(user)` + `issueRefresh(user.id, family.id)` (**기존 메서드 재사용**, `token.service.ts:57/65/72`).
     - `recordAuthEventBestEffort({ type:'oauth_login', ... })`(신규 user면 추가로 `'register'` 가능 — `auth.service.ts:134` 패턴 재사용; OAuthService에서 동등 헬퍼 또는 AuthService에 위임).
     - `returnTo`는 stored 값 사용(콜백 시점 재검증). 반환은 `AuthTokenResponse`(+ returnTo) → 컨트롤러가 쿠키·리다이렉트 처리.
   - 의존: `@InjectRepository(User|OAuthIdentity)`, `SESSION_REDIS` RedisService, `TokenService`, `OAUTH_PROVIDER`.
7. **신규 `src/auth/oauth.controller.ts`** — `@Controller({ path: 'auth/oauth', version: '1' })`:
   - `@Post('google') start(@Body() dto: OAuthStartDto)` → `{ authorizeUrl }`(인터셉터가 `{code,message,data}`로 감쌈). `dto.returnTo?` 선택.
   - `@Get('google/callback') callback(@Query() q: OAuthCallbackDto, @Req, @Res passthrough)`:
     - `q.error`(사용자 거부 등) 처리 → 에러 리다이렉트.
     - `oauthService.callback(...)` → **`setRefreshCookie`(기존 `auth.controller.ts:95` 로직 공유/추출)** → `302` `returnTo`(allowlist) 로 리다이렉트. (access는 SPA가 후속 `/auth/refresh`로 수령.)
   - 쿠키 헬퍼는 `AuthController`와 **중복 방지**: `setRefreshCookie/getRefreshCookieName/isProduction`를 작은 공유 유틸(예 `src/auth/refresh-cookie.util.ts`)로 추출하거나 양 컨트롤러가 동일 구현 참조. **cross-site `SameSite=None;Secure` 분기는 여기 한 곳에서** (password 경로와 정합).
8. **신규 DTO** `src/auth/dto/oauth-start.dto.ts`(`returnTo?: @IsUrl/@IsOptional`), `src/auth/dto/oauth-callback.dto.ts`(`code: @IsString`, `state: @IsString`, `error?`, `error_description?`). class-validator(`login.dto.ts` 패턴).

### E. 모듈/설정 배선

9. **`src/auth/auth.module.ts`** — `TypeOrmModule.forFeature([... , OAuthIdentity])`, providers에 `OAuthService`·`GoogleOAuthProvider`(`{ provide: OAUTH_PROVIDER, useClass: GoogleOAuthProvider }`), controllers에 `OAuthController`. token 교환에 axios 쓰면 `HttpModule` import. `TokenService`는 이미 provider(재사용).
10. **`src/config/env.validation.ts`** — Joi 추가: `GOOGLE_OAUTH_CLIENT_ID: Joi.string()`(prod required, dev allow ''), `GOOGLE_OAUTH_CLIENT_SECRET: Joi.string().allow('')`(**로깅 금지**), `GOOGLE_OAUTH_REDIRECT_URI: Joi.string().uri()`, `OAUTH_STATE_TTL_SEC: Joi.number().integer().positive().default(600)`, `WEB_APP_URL: Joi.string().uri().default('http://localhost:5173')`, `OAUTH_ALLOWED_RETURN_ORIGINS: Joi.string().default(<WEB_APP_URL>)`, (선택) `REFRESH_COOKIE_CROSS_SITE: Joi.boolean()...default(false)`. **JWT\_\* 키는 기존 재사용**(`env.validation.ts:50-53`).
11. **`.env.example`** — 위 키 placeholder 추가. **client secret은 더미**(`GOOGLE_OAUTH_CLIENT_SECRET=` 빈값 + 주석 "운영 Secret으로 교체, 절대 커밋 금지"). 인프라 슬라이스 Secret 키명과 1:1.
12. **`src/app.setup.ts`** — `app.enableCors({ origin: <OAUTH_ALLOWED_RETURN_ORIGINS/WEB_APP_URL>, credentials: true })` 추가(SPA XHR가 refresh 쿠키 동반 호출 가능하게). **콜백 GET 자체는 top-level 네비게이션이라 CORS 무관**이나, 후속 `/auth/refresh`·API 호출에 필요. frontend 슬라이스와 origin 목록 정합.
13. **`package.json`** — `google-auth-library`(승인 후). 폴백 시 `jose`.

### F. 테스트 (TDD — 보안 경로 우선)

14. **신규 `src/auth/oauth.service.spec.ts`**(fake `OAuthProvider` 주입):
    - **state 불일치/만료 → `callback` 거부**(redis에 entry 없음 → `UnauthorizedException`, 토큰 미발급).
    - **state 단회용**: 동일 state 2회 콜백 → 2번째 거부(첫 콜백이 del).
    - **nonce 불일치 → 거부**(fake provider가 nonce 안 맞는 profile/throw).
    - **신규 구글 사용자**: identity·user 없음 + `emailVerified:true` → user 생성(`password_hash` NULL) + identity insert + access/refresh 발급.
    - **이메일 충돌 자동 연결**: 동일 email password user 존재 + `emailVerified:true` → 기존 user에 identity 연결(새 user 생성 안 함).
    - **미검증 이메일 거부**: `emailVerified:false` → 생성·연결 안 함, 거부.
    - **기존 identity 재로그인**: `(google, sub)` 존재 → 동일 user 토큰 발급.
15. **신규 `src/auth/oauth/google-oauth.provider.spec.ts`** — `verifyAndExtract`가 aud 불일치/만료/서명 실패/nonce 불일치 시 throw(라이브러리 모킹). `buildAuthorizationUrl` 쿼리 파라미터(S256·scope·redirect_uri) 단언.
16. **회귀(재사용 탐지·회전)** — `token.service.spec.ts` 기존 통과 유지 + **OAuth 발급 토큰도 `rotate`/재사용 시 family 폐기** 단언(OAuth가 동일 코어 사용함을 증명). 별도 케이스 추가.
17. **`test/app.e2e-spec.ts`** — Nest TestingModule에서 `OAUTH_PROVIDER`를 **fake로 override**:
    - `POST /v1/auth/oauth/google` → `{code,message,data:{authorizeUrl}}`, authorizeUrl에 state·code_challenge·S256 포함.
    - 유효 콜백(fake가 검증 통과 profile 반환) → `302` returnTo(allowlist) + `Set-Cookie` refresh(httpOnly; prod 시 `SameSite=None;Secure`) → 이어서 `POST /v1/auth/refresh`(그 쿠키)로 access 발급 성공.
    - **state 누락/위조 콜백 → 거부**(302 에러 또는 401, 토큰 미발급).
    - **이메일 충돌**: 사전 등록(password)된 email로 verified 콜백 → 동일 user로 수렴(중복 user 미생성, `users` row 수 불변).
    - 소유자 격리·기존 password 로그인/refresh **회귀 통과**.

---

## 작업 순서 (TDD)

1. `AddOauthIdentities` 마이그레이션(테이블 + CHECK 확장) + `OAuthIdentity` 엔티티 + `AuthEventType` 유니온 동기. 마이그레이션 적용 확인.
2. `oauth-provider.port.ts`(인터페이스·토큰) + **fake provider**(테스트용) 먼저. `oauth.service.spec.ts` **먼저 작성**(state·nonce·이메일충돌·미검증·재로그인 케이스) → `OAuthService` 구현으로 초록.
3. `GoogleOAuthProvider` 실 impl + spec(라이브러리 모킹). 의존성(`google-auth-library`) **승인 후** 추가.
4. DTO + `OAuthController`(start/callback) + 쿠키 헬퍼 공유 추출(cross-site 분기 한 곳). `auth.module` 배선.
5. env.validation/.env.example/CORS(app.setup) + cross-site 쿠키 분기.
6. e2e(provider override): 시작·유효콜백·state위조·이메일충돌·refresh연계 + password/회전 회귀.
7. 검증: `pnpm typecheck && lint && npx jest`(unit) + e2e(인프라 기동, redis-session 필요) — **전부 실제 출력 확인**. 보안 검증 결과(거부 경로 로그) 결과 보고에 첨부.

## 리스크 / 완화

- **(HIGH) CSRF/state 우회**: state 단회용 redis 저장 + 콜백 get→del + 불일치/만료 거부. 명시 e2e(위조·누락·재사용).
- **(HIGH) 이메일 기반 계정 탈취**: `email_verified` 미검증이면 생성·연결 **금지**. verified-only 자동 연결. 미검증 거부 테스트.
- **(HIGH) ID token 위조/리플레이**: 서명(JWKS)·iss·aud·exp는 `google-auth-library`, **nonce 직접 대조**로 리플레이 차단. provider spec에서 각 실패 throw 단언.
- **(HIGH) client secret 유출**: `.env`(더미)/Secret만, 로그·응답·에러메시지에 secret 비포함. `.env.example`은 빈값+경고. 인프라 Secret 키 정합.
- **(HIGH) cross-site 쿠키 회귀**: `SameSite=None;Secure`는 prod만, 로컬 `lax` 유지(분기 한 곳). password·OAuth 양 경로 e2e로 보호. `None`은 Secure/HTTPS 필수임을 문서화.
- **(MED) 오픈 리다이렉트**: `returnTo`는 `OAUTH_ALLOWED_RETURN_ORIGINS` allowlist 정확 검증, 미일치 시 기본값. redirect_uri는 구글 콘솔·env 단일 정확 매칭.
- **(MED) 계약면 6 드리프트**: `auth_events.type` CHECK ↔ 유니온, env Joi ↔ provider 키 — 타입체크 + 부팅 e2e + 명시 단언.
- **(MED) 토큰 코어 우회**: OAuth가 `TokenService` 우회해 자체 발급하면 회전/재사용 탐지 누락 → **반드시 기존 메서드 재사용**, OAuth 토큰 회전/재사용 회귀 테스트로 증명.
- **(MED) 동시 콜백 경쟁**: `oauth_identities`/`users` UNIQUE로 DB 최종 방어 + catch-and-refetch.
- **(LOW) 신규 의존성**: `google-auth-library` 승인 필요. 거부 시 `jose` 폴백 경로 명시.
- **(LOW) 구글 거부/에러 콜백**: `error` 쿼리 → 에러 리다이렉트, 토큰 미발급.

## 검증 방법

- **단위(거부 경로 우선)**: state 불일치/만료/재사용, nonce 불일치, 미검증 이메일, 이메일 충돌 자동연결, 기존 identity 재로그인 — `oauth.service.spec.ts` 실제 출력.
- **provider 검증**: ID token aud/exp/서명/nonce 실패 throw, authorize URL 파라미터(S256) 단언.
- **e2e**: 시작 응답 포맷·authorizeUrl, 유효 콜백 302+refresh쿠키→`/auth/refresh` access 발급, state 위조 거부, 이메일 충돌 시 user 수 불변, password/회전 회귀.
- **회귀**: 기존 password 로그인·refresh 회전·재사용 탐지 e2e/유닛 전부 초록.
- 전부 실제 실행 출력 첨부 후 "통과" 선언.

## Acceptance Criteria (testable)

- [ ] `POST /v1/auth/oauth/google` → `{code,message,data:{authorizeUrl}}`, authorizeUrl에 `state`·`code_challenge`·`code_challenge_method=S256`·`scope=openid email profile` 포함.
- [ ] state 불일치/누락/만료/재사용 콜백 → **거부**(토큰 미발급, user 미생성).
- [ ] nonce 불일치 ID token → 거부.
- [ ] 신규 구글 사용자(verified) → user 생성(`password_hash` NULL) + `oauth_identities` insert + 자체 access/refresh 발급.
- [ ] 이메일 충돌(기존 password user, verified) → 기존 user에 연결, `users` row 수 불변(중복 생성 없음).
- [ ] 미검증 이메일(`email_verified=false`) → 생성·연결 거부.
- [ ] OAuth 발급 refresh도 **회전 + 재사용 시 family 폐기**(기존 코어 재사용 증명).
- [ ] 콜백 → refresh 쿠키(httpOnly; prod `SameSite=None;Secure`) 세팅 후 `/auth/refresh`로 access 수령 e2e.
- [ ] `returnTo`/redirect_uri allowlist·정확 매칭(오픈 리다이렉트 거부).
- [ ] client secret 코드/응답/로그 미노출, `.env.example` 빈값+경고.
- [ ] `auth_events`에 `oauth_login` 기록, CHECK ↔ 유니온 동기(부팅 정상).
- [ ] `typecheck && lint && jest && e2e` 전부 초록 + password/회전 회귀 통과.

## ADR (이 슬라이스)

- **Decision**: ADR-007 OAuth 2.1(PKCE S256·state·nonce·exact redirect)을 `OAuthProvider` 포트(구글 impl) 뒤에 구현. 콜백은 ID token 검증 후 **기존 `TokenService`로 자체 access/회전 refresh 발급**(소셜/로컬 동일 세션 체계). state/PKCE는 `redis-session`에 단회용 저장. 콜백은 refresh 쿠키만 심고 SPA가 `/auth/refresh`로 access 수령.
- **이메일 충돌 정책(결정)**: `email_verified===true`일 때만 동일 email 기존 계정 **자동 연결**, 미검증이면 거부. 신규 email → user 생성(`password_hash` NULL). `users_email_unique`가 이미 존재(`InitAuth.ts:17`)해 "분리 계정"은 스키마상 불가.
- **PKCE 결정**: confidential client(서버가 secret 보유)임에도 ADR-007/2.1에 따라 **S256 PKCE 의무 적용**(plain 금지), nonce로 ID token 리플레이 추가 방어.
- **Drivers**: 토큰 코어 재사용(회전·재사용 탐지·감사 일원화), CSRF/리플레이 방어의 테스트 가능성, cross-site 정합.
- **Alternatives considered**: 302 직접 시작(포맷/cross-site 충돌), access를 URL fragment 전달(히스토리 노출), 이메일 충돌 항상 거부(연결 UI 부재로 UX 최악·후속 승격), 분리 계정(스키마상 불가), `jose` 수동 JWKS(의존성 거부 시 폴백) — 모두 비채택/폴백.
- **Consequences**: 신규 의존성 `google-auth-library`(승인 필요), `oauth_identities` 테이블 + `auth_events.type` CHECK 확장, cross-site 쿠키/CORS 도입(password 경로에도 영향 → 회귀 보호), 배포 순서 제약(마이그레이션→API), state TTL/Secret 운영 키 신설.
- **Follow-ups**: "설정에서 계정 연결/해제" UI 슬라이스(이메일 충돌 수동 연결 옵션), 추가 provider(Apple/Kakao) impl, refresh 쿠키 정책을 frontend 슬라이스에서 최종 확정, OAuth 로그인 rate limit, `auth_events`에 OAuth 메타(provider) 확장.

---

## 의존 슬라이스와의 계약 (미존재 슬라이스 — 키만 고정)

- **frontend(`week2-frontend-trend-chart-slice.md`, 향후)**: SPA가 `data.authorizeUrl`로 top-level 이동, 콜백 후 `/auth/refresh`로 access 수령, XHR는 `credentials: 'include'`. CORS origin·`SameSite=None;Secure`는 본 슬라이스가 환경 분기로 제공.
- **infra(`infra-terraform-gke-slice.md`, 향후)**: `GOOGLE_OAUTH_CLIENT_ID/SECRET/REDIRECT_URI`를 K8s Secret으로 주입. 키명은 §E-10/11 env 키와 1:1. secret은 절대 ConfigMap/이미지에 넣지 않음.

## Consensus Trail

- **Planner v1 (본 문서)**: 실제 코드(`src/auth/*`, `InitAuth`, `token.service`) 인용 기반 초안. `oauth_identities` 미존재 확인 → 마이그레이션 추가. 이메일 충돌(verified-only 자동연결)·PKCE S256·cross-site 쿠키·provider 추상화·토큰 코어 재사용 반영. → Architect/Critic 검토 대기.
