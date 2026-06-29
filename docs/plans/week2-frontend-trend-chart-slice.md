# Plan — Week2 Slice: Next.js 정적 SPA 추세 차트 + `GET /trends`·`GET /sessions` + cross-site 인증 통합

> Status: **DRAFT (pending approval)** — 실행 승인 전까지 코드 변경 없음. 이 문서는 구현 에이전트에게 넘기는 정본이다.
> Scope: ROADMAP Week 2 의 "추세 차트" 화면 + 이를 떠받칠 최소 조회 API(`/trends`, `/sessions` 목록) + 정적 SPA가 GKE API에 cross-site로 붙는 인증 통합. 업로드 UI·피드백 카드(RAG)·OAuth 버튼은 후속 슬라이스.
> 선행(필독): `week2-audio-metrics-slice.md`(지표 정의·`analyzer_version` north star), `infra-terraform-gke-slice.md`(GCS 정적 호스팅 버킷·도메인·CORS — **미작성, 이 슬라이스의 forward dependency**). ADR-011(정적 export→GCS), ADR-007(인증·쿠키), ADR-006(GCS).
> 후속: `week3-oauth-google-slice.md`(구글 로그인 버튼), 업로드 UI 슬라이스, 피드백 카드(RAG) 슬라이스.

## 목표 한 줄

`Next.js 정적 export(SSG)`로 빌드한 **순수 클라이언트 SPA**가 GCS에 호스팅되어, 로그인(access=메모리 / refresh=cross-site 쿠키) 후 **세션 목록**과 **지표 추세 차트(Recharts)**를 보여준다. 차트 데이터는 신규 **`GET /trends?metric=`**(소유자 격리, 포인트마다 `analyzer_version` 동반)와 **`GET /sessions`**(목록, 현재 미존재)에서 온다. API는 **cross-site 쿠키(SameSite=None; Secure) + CORS credentials**를 처음으로 허용하도록 최소 수정한다. 응답 포맷 `{code,message,data}` 언랩은 프론트 fetch 레이어 한 곳에서 처리한다.

## RALPLAN-DR Summary

### Principles

1. **백엔드를 보여주는 최소한의 창**(ADR-011): FE 완성도에 욕심내지 않는다. "동작하고 깔끔" + 정적 export 한정(서버 컴포넌트·SSR·ISR 미사용).
2. **측정 일관성 계승**(north star, `week2-audio-metrics-slice.md`): 추세선은 **정의가 같은 구간**에서만 의미가 있다. `analyzer_version`이 섞인 포인트를 한 선으로 그리면 정의 드리프트가 추세를 오염 → 포인트마다 버전을 싣고 **버전 경계를 시각적으로 표시/분리**한다.
3. **소유자 격리 불변**(AGENTS §5): 모든 조회는 `WHERE user_id = :userId`. `/trends`·`/sessions` 둘 다 e2e로 격리 증명.
4. **응답 포맷 단일 언랩**(AGENTS §4): `{code,message,data}` 해제는 fetch 레이어 한 곳. 화면 컴포넌트는 `data`만 본다.
5. **시크릿이 정적 번들에 들어가지 않는다**: 빌드타임 주입은 `NEXT_PUBLIC_*`(공개 가능값=API base URL)만. 비밀은 어떤 경로로도 정적 산출물에 넣지 않는다.
6. **최소 변경**: API는 조회 2개 + cross-site 활성화에 필요한 지점만 수정. 기존 핸들러·인증 코어 로직 불변.

### Decision Drivers (top 3)

1. **cross-site 인증의 정확성**: 정적 SPA(GCS 도메인) ↔ API(GKE 도메인)는 **다른 site** → refresh 쿠키가 `SameSite=Lax`(현재값)면 cross-site 요청에 **전송 안 됨**. 동시에 CORS 자체가 현재 **미설정**(app.setup.ts에 `enableCors` 없음) → 브라우저가 모든 cross-origin 호출을 막는다. 이 두 가지가 이 슬라이스의 최대 리스크이자 핵심 선결.
2. **추세 무결성(north star 계승)**: `analyzer_version` 미동반 추세선은 보정 전후 정의를 한 선에 섞어 트렌드 제품의 단 하나의 약속을 깬다 → API·차트 양쪽에서 버전을 1급 데이터로.
3. **정적 export ↔ 동적 데이터(user 세션 id)의 충돌**: `output: 'export'`는 동적 라우트 세그먼트에 빌드시 `generateStaticParams`를 요구하는데, 사용자 세션 id는 빌드 때 알 수 없다 → **세션 상세를 동적 세그먼트로 두면 정적 export가 불가**. 라우팅 모델을 처음부터 정적-export 친화적으로 잡아야 한다.

### Viable Options

**O-인증-쿠키 — refresh 쿠키 cross-site 전송 방식**

- (A, 채택) **`SameSite` / `Secure`를 환경변수로** 만들어 **prod=`None`+`Secure`**, **dev=`Lax`+`secure=false`**. 근거: 로컬은 web(localhost:3002)·api(localhost:3000)가 **둘 다 localhost = same-site**라 `Lax`로 쿠키 전송됨(포트만 다른 건 same-site). prod만 진짜 cross-site라 `None;Secure` 필요. 브라우저는 `SameSite=None`에 `Secure` 없으면 쿠키를 거부하므로 두 값을 **함께** 토글.
- (B, 비채택) 항상 `None;Secure` 하드코딩: 로컬 http(비-Secure)에서 쿠키가 안 붙어 dev 로그인 흐름이 깨짐.
- (C, 비채택) 토큰을 쿠키 대신 Authorization 헤더로만(refresh도 바디로): ADR-007의 `httpOnly` refresh 쿠키 결정 위반 → ADR 없이는 불가.

**O-access-저장 — access token 저장 위치**

- (A, 채택) **메모리(JS 모듈 변수 / React context)**: XSS로 토큰 탈취 표면 최소화(localStorage 대비). 트레이드오프 = **하드 리프레시 시 access 소실** → 부팅 시 `POST /v1/auth/refresh`(httpOnly 쿠키로 자동 전송)로 **silent re-auth**해서 복구. 이게 표준 패턴.
- (B, 비채택) `localStorage`: 새로고침에 강하지만 XSS에 토큰 노출. 백엔드 플래그십에서 "인증 밑바닥 이해"를 어필하는 ADR-007 취지와 어긋남.
- 결론: 메모리 + 부팅 silent refresh. refresh 쿠키만이 영속 신뢰원.

**O-라우팅 — 정적 export에서 세션 상세 표현**

- (A, 채택) **쿼리스트링 기반 상세**(`/sessions?id=<uuid>`, `/trends?metric=<m>`) + **클라이언트 라우팅**: 모든 라우트가 빌드시 정적(동적 세그먼트 0개) → `output: 'export'`와 무충돌. 상세는 search param 읽어 클라이언트에서 fetch.
- (B, 폴백) `[id]` 동적 세그먼트 + `dynamicParams`/catch-all: 정적 export에선 `generateStaticParams` 필수라 미지의 id에 부적합. 굳이 쓰면 GCS `NotFoundPage=index.html` 폴백에 의존해야 해 취약 → A 우선.

**O-목록 API — `GET /sessions` 신설 위치**

- (A, 채택) 기존 `SessionsController`/`SessionsService`에 `list()` 추가(리포지토리 재사용). `/trends`는 **같은 `SessionsModule` 안 신규 `TrendsController`+`TrendsService`**(이미 `TypeOrmModule.forFeature([Session, SessionMetric])` 보유 → 추가 모듈 배선 최소).
- (B, 비채택) 최상위 별도 `TrendsModule`: 리포지토리 재배선 필요 → 최소변경 위배.

**선택: 인증-쿠키 A + access 메모리 A + 라우팅 A(쿼리스트링) + 목록/추세 A(SessionsModule 내).**

---

## 확정 상수·계약 (이 슬라이스에서 고정)

- **API base path**: 라우트는 URI 버저닝(`prefix: 'v'`). 따라서 실제 경로는 **`/v1/auth/login`, `/v1/sessions`, `/v1/trends`**. 프론트 base URL은 `NEXT_PUBLIC_API_BASE_URL`(예: `https://api.singruler.example`)이고 fetch 레이어가 `/v1/...`을 붙인다.
- **시간축 = `sessions.created_at`**: PROJECT_SPEC §5는 `recorded_at`을 적었지만 **실제 `Session` 엔티티에 `recorded_at` 컬럼은 없다**(있는 건 `created_at`/`updated_at`). 이 슬라이스는 **`created_at`을 추세 x축**으로 쓴다. `recorded_at` 도입은 별도 슬라이스(스키마 변경) — 여기서 지어내지 않는다.
- **추세 포함 대상**: 해당 `metric` 컬럼이 `NOT NULL`인 세션만 포인트로 포함(분석 완료 = `session_metrics` 행 존재 & 값 있음). `status='analyzed'`와 메트릭 존재가 사실상 동치.
- **허용 metric 화이트리스트**(쿼리 인젝션 차단 — 사용자 입력을 컬럼명에 절대 직접 보간하지 않음): `pitch_stability_cents`, `f0_min_hz`, `f0_max_hz`, `longest_sustain_s`, `dynamic_range_st`, `voiced_ratio`, `duration_s`, `voiced_frame_count`. DTO `@IsEnum`으로 검증 → 미허용 값은 **400**. 내부에서 enum 키 → 컬럼명 **상수 맵**으로만 변환.
- **버전 동반**: `/trends` 응답의 각 포인트는 `analyzerVersion`을 포함하고, 응답 최상위에 `versions: string[]`(등장한 버전 distinct 목록)을 둔다. 차트는 `versions.length > 1`이면 버전 경계 마커/세그먼트 분리.

## API 응답 계약 (이 슬라이스에서 확정)

> 전부 글로벌 인터셉터가 `{ code, message:'ok', data }`로 감싼다. 아래는 `data`의 형태.

**`GET /v1/trends?metric=pitch_stability_cents` →**

```ts
{
  metric: 'pitch_stability_cents',
  points: Array<{
    sessionId: string,
    recordedAt: string,      // ISO — sessions.created_at (위 상수 참조)
    value: number,
    analyzerVersion: string | null,
  }>,                         // created_at ASC 정렬, 소유자 격리
  versions: string[],         // 포인트에 등장한 analyzer_version distinct (null 제외)
}
```

**`GET /v1/sessions` →** `SessionResponse[]`(기존 `toSessionResponse` 재사용, `metric` 포함) — 소유자의 세션을 `created_at DESC` 정렬. (페이지네이션은 단순 `limit` 기본값만, 커서 페이징은 후속.)

## 계약면 (Contract Surface — 동기 필수)

1. **API 엔드포인트 경로/버전**: `/v1/trends`, `/v1/sessions` (URI 버저닝 — 프론트 fetch base와 일치).
2. **응답 언랩 규약**: 백엔드 `{code,message,data}` ↔ 프론트 fetch 레이어 `unwrap()`. 성공 판정 기준(`message==='ok'` 또는 `code` 범위)을 한 곳에 고정.
3. **metric enum**: 백엔드 `TrendMetric` enum/화이트리스트 ↔ 프론트 차트가 호출하는 metric 문자열 집합 — **불일치 시 400**. 같은 목록을 양쪽에 둔다(드리프트 주의 — §리스크).
4. **인증 cross-site 3-튜플**: API CORS `origin`(=web 도메인) + `credentials:true` ↔ 쿠키 `SameSite/Secure` ↔ 프론트 `fetch(credentials:'include')`. **셋 중 하나라도 빠지면 로그인 흐름 전체가 조용히 깨진다** → 통합 검증 절차(§검증)로 강제.
5. **빌드타임 env**: `NEXT_PUBLIC_API_BASE_URL`(프론트) ↔ API CORS 허용 origin(백엔드 `WEB_ORIGIN`) — 도메인 한 쌍이 양쪽 일치.

## 변경/추가 파일 · 함수

### A. NestJS API — 조회 2개 (소유자 격리)

1. **`src/sessions/dto/trends-query.dto.ts`** _(신규)_ — `class TrendsQueryDto { @IsEnum(TrendMetric) metric!: TrendMetric }`. `TrendMetric` enum = 위 화이트리스트(키=camelCase, 값=snake_case 컬럼명 매핑은 service 상수). 글로벌 `ValidationPipe`가 미허용 metric을 400 처리.
2. **`src/sessions/trends.service.ts`** _(신규)_ — `getTrend(userId, metric): Promise<TrendResponse>`.
   - `SessionMetric` ↔ `Session` JOIN QueryBuilder: `WHERE session.userId = :userId AND metric.<col> IS NOT NULL ORDER BY session.createdAt ASC`. `<col>`은 **enum→컬럼명 상수 맵에서만** 취득(사용자 입력 직접 보간 금지).
   - 결과를 `{ metric, points:[{sessionId, recordedAt, value, analyzerVersion}], versions }`로 매핑. `recordedAt = toIsoString(session.createdAt)`.
3. **`src/sessions/trends.controller.ts`** _(신규)_ — `@Controller({ path: 'trends', version: '1' })` + `@UseGuards(JwtAuthGuard)`. `@Get() getTrend(@CurrentUser() user, @Query() dto: TrendsQueryDto)`.
4. **`src/sessions/sessions.controller.ts`** _(수정)_ — `@Get() async list(@CurrentUser() user)` 추가(목록). 기존 `@Get(':id')` 위/아래 라우트 충돌 없음(루트 vs `:id`).
5. **`src/sessions/sessions.service.ts`** _(수정)_ — `listOwned(userId): Promise<SessionResponse[]>` 추가. `find({ where:{userId}, relations:{metric:true}, order:{createdAt:'DESC'} })` → `toSessionResponse` 매핑. 기존 `SessionResponse`/`toMetricResponse` 재사용(신규 인터페이스 불필요).
6. **`src/sessions/sessions.module.ts`** _(수정)_ — `controllers`에 `TrendsController`, `providers`에 `TrendsService` 추가(이미 `forFeature([Session, SessionMetric])` 보유).

### B. NestJS API — cross-site 활성화 (인증)

7. **`src/app.setup.ts`** _(수정)_ — `app.enableCors({ origin: <WEB_ORIGIN env>, credentials: true })` 추가(현재 **CORS 미설정**). origin은 정확 일치(배열 허용), `credentials:true` 필수(쿠키 전송). helmet과 순서 확인.
8. **`src/auth/auth.controller.ts`** _(수정)_ — `setRefreshCookie`/`clearRefreshCookie`의 `sameSite`·`secure`를 **env 기반**으로:
   - `sameSite: <COOKIE_SAMESITE env: 'lax'|'none'>`, `secure: <COOKIE_SECURE env: bool>`.
   - prod: `none`+`true`(진짜 cross-site), dev: `lax`+`false`(localhost same-site, http). `httpOnly`·만료 로직은 불변. (기존 `isProduction()` 분기를 env 값으로 대체하되 동작 호환.)
9. **`src/config/env.validation.ts`** _(수정)_ — 추가:
   - `WEB_ORIGIN: Joi.string().uri().default('http://localhost:3002')` (CORS origin, 콤마분리 다중 허용 고려).
   - `COOKIE_SAMESITE: Joi.string().valid('lax','none').default('lax')`.
   - `COOKIE_SECURE: Joi.boolean().truthy('true').falsy('false').default(false)`.

### C. 프론트엔드 — `apps/web/` _(신규 디렉터리, 자기완결)_

> 루트는 yarn(`barebones`)이지만 FE는 **독립 패키지**(자체 `package.json`+lockfile). 루트 빌드/타입체크에 끼우지 않아 API 파이프라인 무영향. (AGENTS §3 목표 구조의 `/apps/web` 자리. `src/` 평면 구조의 모노레포 이전은 별개 follow-up.)

10. **`apps/web/package.json`** — `next`(정적 export), `react`/`react-dom`, `recharts`, `@tanstack/react-query`, 테스트(`vitest`+`@testing-library/react`+`jsdom` 또는 `jest`+RTL — 택1, 가벼운 `vitest` 권장). 스크립트: `dev`, `build`(=`next build`, export 포함), `test`, `typecheck`.
11. **`apps/web/next.config.mjs`** — `{ output: 'export', images: { unoptimized: true } }`(정적 export, 이미지 최적화 서버 불필요). `trailingSlash` 정책 결정(GCS object 경로 매칭 — `true` 권장: 디렉터리 index.html 매핑이 GCS website에 자연스러움).
12. **`apps/web/tsconfig.json`**, **`apps/web/.env.example`**(`NEXT_PUBLIC_API_BASE_URL=`).
13. **`apps/web/lib/api.ts`** — fetch 래퍼:
    - `apiFetch(path, init)`: `${NEXT_PUBLIC_API_BASE_URL}${path}`, `credentials: 'include'`, `Authorization: Bearer <메모리 access>` 주입.
    - `unwrap(res)`: `{code,message,data}` 파싱 → 성공이면 `data`, 실패면 throw(메시지 보존). 성공 판정 한 곳.
    - **401 시 1회 silent refresh**: `POST /v1/auth/refresh`(쿠키 자동) → 새 access 메모리 저장 → 원요청 재시도. refresh도 실패면 로그아웃 상태로.
14. **`apps/web/lib/auth.tsx`** — access token을 **메모리(context/모듈 변수)**에 보관. `bootstrap()`(앱 마운트 시 `/v1/auth/refresh` 호출해 새로고침 후 세션 복구), `login()`, `logout()`. localStorage 미사용.
15. **`apps/web/app/layout.tsx`**, **`apps/web/app/providers.tsx`** — React Query Provider + Auth Provider(부팅 시 silent refresh).
16. **`apps/web/app/login/page.tsx`** — 이메일/비밀번호 로그인 폼 → `login()` → `/trends`로 이동. (구글 버튼 자리만, 구현은 week3.)
17. **`apps/web/app/sessions/page.tsx`** — `GET /v1/sessions` 목록(React Query). 행 클릭 → `?id=<uuid>` search param으로 같은 페이지에서 상세 지표 패널 렌더(동적 세그먼트 미사용 → 정적 export 호환).
18. **`apps/web/app/trends/page.tsx`** — metric 선택 + `<TrendChart>`. 기본 metric=`pitch_stability_cents`.
19. **`apps/web/components/TrendChart.tsx`** — Recharts `LineChart`. props: `points`, `versions`.
    - **버전 경계 처리(north star)**: `versions.length > 1`이면 버전 변경 지점에 `ReferenceLine`/색 구분 또는 세그먼트 분리 + 범례. 한 선으로 뭉개지 않음.
    - **빈/단일 데이터**: `points.length===0` → "분석된 세션 없음" placeholder. `points.length===1` → 점 1개라도 dot 렌더(라인은 점 하나라 안 보임 → dot 강조).

### D. 테스트 (TDD — API 계약 먼저, 프론트는 핵심 렌더/인증 흐름)

20. **`test/app.e2e-spec.ts`** _(수정)_ — API 계약 e2e:
    - `GET /v1/trends?metric=pitch_stability_cents`: userA 세션 2개 분석 → 포인트 2개, `created_at ASC` 정렬, 각 포인트 `analyzerVersion` 존재, `versions` 배열. **소유자 격리**: userB 토큰으로 같은 호출 → userA 포인트 0개(빈 배열). 응답 `{code,message,data}` 포맷.
    - **미허용 metric**(`?metric=nope`) → **400**.
    - `GET /v1/sessions`: userA는 자기 세션만(개수/소유자), userB 세션 비노출.
    - 회귀: 기존 `GET /:id` 소유자 격리(404) 유지.
21. **`apps/web/lib/api.test.ts`** _(신규)_ — fetch 래퍼: (a) `{code,message:'ok',data}` → `data` 반환, (b) 실패 포맷 → throw, (c) 401 → refresh 호출 후 재시도(모킹), (d) `credentials:'include'` 부착 단언.
22. **`apps/web/lib/auth.test.tsx`** _(신규)_ — `bootstrap()`이 마운트 시 `/v1/auth/refresh`를 호출해 access를 메모리에 채우는지(모킹), 실패 시 비로그인 상태인지.
23. **`apps/web/components/TrendChart.test.tsx`** _(신규)_ — (a) 빈 points → placeholder, (b) 단일 point → dot 렌더, (c) `versions.length>1` → 버전 경계 요소 렌더(ReferenceLine/세그먼트). RTL로 DOM 단언.

### E. 인프라 (forward dependency — `infra-terraform-gke-slice.md`에서 구현, 여기선 계약만 명시)

24. **GCS 정적 호스팅 버킷**: website config `MainPageSuffix=index.html`, **`NotFoundPage=index.html`**(또는 `404.html`) → **클라이언트 라우팅 404 폴백**(새로고침/딥링크 시 index.html 반환). 단, 쿼리스트링 라우팅(O-라우팅 A) 채택으로 폴백 의존도는 낮음.
25. **캐시 무효화**: `index.html`은 `Cache-Control: no-cache`(즉시 갱신), 해시된 정적 에셋(`/_next/static/*`)은 장기 캐시. 배포 후 CDN/버킷 캐시 무효화 절차.
26. **API CORS origin = 이 버킷/도메인**: `WEB_ORIGIN` env에 주입. (업로드 직접 PUT용 **버킷 CORS**는 업로드 UI 슬라이스 소관 — 이 슬라이스 범위 밖이나, 같은 인프라 슬라이스에서 함께 잡으면 효율적이라고 메모.)
27. **빌드/배포**: GitHub Actions에서 `apps/web` `next build`(export) → `out/` → `gsutil rsync`/terraform로 버킷 동기화. `NEXT_PUBLIC_API_BASE_URL`은 빌드 환경 주입(시크릿 아님, 공개 URL).

---

## 작업 순서 (TDD)

1. **(API 계약 먼저)** `test/app.e2e-spec.ts`에 `/trends`(정렬·버전·소유자격리·400)·`/sessions`(목록·격리) 단언 추가 → 빨강 확인.
2. API 구현: `TrendsQueryDto`(enum) → `TrendsService`(JOIN·화이트리스트 맵·격리) → `TrendsController` → `SessionsController.list`/`SessionsService.listOwned` → `SessionsModule` 배선. e2e 초록.
3. cross-site 활성화: `env.validation`(WEB_ORIGIN/COOKIE_SAMESITE/COOKIE_SECURE) → `app.setup` `enableCors(credentials)` → `auth.controller` 쿠키 env화. **기존 인증 e2e 회귀 통과**(dev 기본값 lax/secure=false라 기존 동작 보존).
4. **(프론트 스캐폴드)** `apps/web` Next 정적 export 골격(`next.config` `output:'export'`, layout/providers).
5. **(프론트 핵심 테스트 먼저)** `lib/api.test.ts`(언랩·401 refresh·credentials) → `lib/api.ts` 구현. `lib/auth.test.tsx`(부팅 silent refresh) → `lib/auth.tsx`. `TrendChart.test.tsx`(빈/단일/버전경계) → `TrendChart.tsx`.
6. 화면: `login` → `sessions`(목록+`?id` 상세) → `trends`(차트) 결선. React Query로 호출.
7. **정적 빌드 산출물 검증**: `apps/web`에서 `next build` → `out/index.html` 등 산출물 존재 확인(실제 실행 출력).
8. **cross-site 통합 수동 검증**(§검증 절차): 로컬에서 web(:3002)→api(:3000) 로그인→`/trends` 차트 표시까지. 네트워크 탭에서 refresh 쿠키 전송·CORS 헤더 확인.
9. 전부 실제 실행 출력 첨부 후 "통과" 선언.

## 리스크 / 완화

- **cross-site 인증 3중 결합 침묵 실패(HIGH)**: CORS 미설정 + 쿠키 `Lax` + `credentials` 누락 중 하나만 빠져도 로그인이 조용히 깨짐. → 계약면 4를 통합 수동 검증(§검증)으로 강제, dev/prod env 값을 표로 고정. 브라우저는 `SameSite=None`에 `Secure` 없으면 쿠키 거부 → 두 값 **항상 함께 토글**.
- **access 메모리 → 새로고침 소실(MED)**: 부팅 silent refresh(`/v1/auth/refresh`, httpOnly 쿠키)로 복구. `lib/auth.test.tsx`가 이 경로를 고정. localStorage 미사용으로 XSS 토큰 탈취 표면 축소.
- **정적 export ↔ 동적 id(MED)**: 쿼리스트링 라우팅(`?id=`)으로 동적 세그먼트 0개 유지 → `generateStaticParams` 불필요. 딥링크 새로고침은 GCS `NotFoundPage=index.html` 폴백으로 보강(2중 안전).
- **추세 버전 오염(MED, north star 계승)**: 포인트마다 `analyzerVersion` + 응답 `versions[]`, 차트가 `versions.length>1`에 경계 표시. 한 선으로 뭉개기 금지(테스트 23c로 강제).
- **metric enum 양쪽 드리프트(MED)**: 백엔드 화이트리스트 ↔ 프론트 metric 문자열이 두 곳. 불일치 시 백엔드 400으로 빨강(테스트 20). 가능하면 프론트 metric 목록 주석에 "백엔드 `TrendMetric` enum과 동기" 명시.
- **SQL 인젝션(metric 컬럼명)(HIGH-if-careless)**: 사용자 입력을 컬럼명에 직접 보간 금지 → enum→컬럼명 **상수 맵**으로만. DTO `@IsEnum`이 1차 차단.
- **시크릿 정적 노출(HIGH-if-careless)**: 정적 번들엔 `NEXT_PUBLIC_*`(공개 URL)만. JWT 시크릿·키 절대 빌드 주입 금지.
- **빈/단일 세션 차트 깨짐(LOW)**: placeholder·dot 처리(테스트 23a/b).
- **`recorded_at` 부재(LOW)**: 시간축을 `created_at`으로 확정(엔티티에 `recorded_at` 없음). 실제 녹음시각 도입은 별도 스키마 슬라이스.
- **FE 의존성 무게/노드 메모리(LOW)**: 정적 export라 **클러스터에 FE 컨테이너 0**(ADR-011) → 런타임 노드 메모리 무영향. 빌드는 CI에서만.

## 검증 방법

- **API 계약 e2e**(실제 실행 출력): `/trends` 정렬·`analyzerVersion`·`versions`·소유자격리·400; `/sessions` 목록·격리; 기존 `/:id` 404 회귀; 응답 `{code,message,data}`.
- **프론트 유닛**(vitest+RTL 실행 출력): fetch 언랩/401-refresh/credentials, 부팅 silent refresh, TrendChart 빈/단일/버전경계.
- **정적 빌드**: `next build` → `apps/web/out/index.html`·`_next/static` 산출물 존재 확인.
- **cross-site 통합(수동, 절차 명시)**:
  1. API를 `WEB_ORIGIN=http://localhost:3002`, `COOKIE_SAMESITE=lax`, `COOKIE_SECURE=false`로 기동.
  2. `apps/web` `NEXT_PUBLIC_API_BASE_URL=http://localhost:3000`로 `next dev`(:3002).
  3. 브라우저: 로그인 → DevTools Network에서 `/v1/auth/login` 응답 `Set-Cookie`(rt) 확인, 이후 `/v1/trends` 요청에 `Cookie: rt=...` 동반 + 응답에 `Access-Control-Allow-Origin`/`Allow-Credentials` 확인.
  4. `/trends`에서 차트(또는 빈 placeholder) 표시 → 새로고침 후에도 silent refresh로 로그인 유지.
- prod cross-site는 인프라 슬라이스 후 실 도메인에서 `None;Secure`로 재검증(이 슬라이스에선 절차만 문서화).
- 전부 실제 출력 첨부 후 "통과" 선언.

## Acceptance Criteria (testable)

- [ ] `GET /v1/trends?metric=pitch_stability_cents`: 소유자 포인트만, `created_at ASC`, 각 포인트 `analyzerVersion`, 최상위 `versions[]` — e2e 통과.
- [ ] `/trends` 미허용 metric → 400 (e2e).
- [ ] `GET /v1/sessions`: 소유자 세션만 노출, 타 사용자 비노출 — e2e 통과.
- [ ] 기존 `GET /:id` 소유자 격리(404) 및 인증 e2e 회귀 통과.
- [ ] fetch 레이어: 성공 언랩=`data`, 실패=throw, 401→refresh 재시도, `credentials:'include'` — 유닛 통과.
- [ ] 부팅 silent refresh로 access 메모리 복구 — 유닛 통과.
- [ ] TrendChart: 빈→placeholder, 단일→dot, 다버전→경계 표시 — 유닛 통과.
- [ ] `next build` 산출물(`apps/web/out/index.html`) 존재.
- [ ] cross-site 로그인→차트 표시 수동 절차 통과(refresh 쿠키 전송·CORS 헤더 확인 스크린샷/로그).
- [ ] `typecheck && lint && jest(e2e) && (vitest) && next build` 전부 초록 — 실제 출력 첨부.

## ADR (이 슬라이스)

- **Decision**: Next.js 정적 export SPA(`apps/web`)를 GCS에 호스팅. 신규 조회 `GET /v1/trends?metric=`(소유자 격리·포인트별 `analyzer_version`·`versions[]`)와 `GET /v1/sessions`(목록)을 `SessionsModule`에 추가. cross-site를 위해 API에 CORS(`credentials`) 처음 활성화 + refresh 쿠키 `SameSite/Secure`를 env화(prod `None;Secure`). access=메모리+부팅 silent refresh, 라우팅=쿼리스트링(정적 export 친화).
- **Drivers**: ADR-011(FE 최소·정적·노드메모리 0), north star(버전 동반 추세), 소유자 격리, cross-site 정확성.
- **Alternatives considered**: access localStorage(XSS 표면), 동적 `[id]` 세그먼트(정적 export 불가), 쿠키 항상 `None;Secure`(dev http 깨짐), 별도 TrendsModule(재배선) — 모두 비채택.
- **Why chosen**: 슬라이스를 얇게 유지(조회 2개+차트 1개)하면서 cross-site 인증 구멍과 추세 버전 오염을 동시에 닫고, ADR-011의 "클러스터 0 부담"을 지킨다.
- **Consequences**: API에 CORS·cross-site 쿠키 설정 영구 추가(보안 표면 관리 필요), 프론트 의존성(Next/Recharts/RQ) 신규, env 3개 추가, `apps/web` 독립 빌드 파이프라인, GCS website/캐시 설정(인프라 슬라이스 의존).
- **Follow-ups**: week3 구글 OAuth 버튼, 업로드 UI(Signed URL 직접 PUT + 버킷 CORS), 피드백 카드(RAG 인용), `recorded_at` 도입(실 녹음시각 x축), 커서 페이지네이션, `src/`→`apps/api` 모노레포 이전, prod 실도메인 cross-site 재검증, CDN/캐시 무효화 자동화.

---

## Consensus Trail

- **Planner v1 (본 문서)**: 코드 실측 기반(CORS 미설정·쿠키 Lax·라우트 v1 버저닝·`/trends`/`/sessions` 미존재·`recorded_at` 부재 확인). cross-site 3중 결합·정적 export 라우팅·버전 오염을 1급 리스크로 박음. → Architect/Critic 검토 대기.
