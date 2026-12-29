# ADR-007 — 인증 (Authentication)

- **상태**: Accepted
- **결정일**: 2026-06-25
- **현재 실행 환경**: 2026-12-29부터 공개 환경 없이 로컬 Docker Compose로 실행한다. 이 문서의 공개 서비스 전제는 결정 당시의 것이며 API의 인증과 사용자별 소유권 검증은 로컬에서도 유지한다. [ADR-001 개정](ADR-001-deployment-orchestration.md) 참고
- **관련 결정**: ADR-005(DB/Redis), ADR-006(오브젝트 스토리지·사용자 격리)

## 컨텍스트

vocal-log는 실 URL로 배포되는 **멀티유저 공개 서비스**다. 사용자별 녹음·지표·피드백을 격리해야 하므로 실제 인증이 필요하다.
포트폴리오 관점의 목표는 **"인증의 밑바닥을 이해한다"를 증명**하는 것이고(QA→백엔드 전환의 깊이 어필), 비용 제약(요금 1순위)도 유지한다.
사용자가 OAuth 2.1을 명시적으로 요구했다 — 신규 구축이므로 2.0이 아니라 2.1 기준으로 간다.

## 결정

**주축 = 직접 구현 + OAuth 2.1 소셜 로그인. 매니지드(Firebase)는 비교 평가만.**

### 1) 로그인 방식

- **자체 이메일/비밀번호**: 비밀번호는 **argon2id**로 해싱(OWASP 권장). 솔트·파라미터 명시.
- **OAuth 2.1 소셜 로그인(Google)**: Authorization Code + **PKCE**. 콜백에서 사용자 생성/연결 후 **자체 토큰 발급** → 소셜·로컬 사용자가 동일한 세션 체계를 공유.

### 2) 토큰 (하이브리드 저장)

- **Access token**: 무상태 **JWT**, 짧은 수명(~15분). 서명은 HS256 기본(향후 멀티서비스면 RS256). API가 무상태로 검증.
- **Refresh token**: **불투명(opaque) 랜덤 토큰**, **Redis에 저장**. 회전(rotation) + 재사용 탐지 + TTL 자동 만료.
  - 회전: refresh 시 새 토큰 발급, 이전 토큰 무효화.
  - 재사용 탐지: 이미 회전된(used) 토큰이 다시 들어오면 → **토큰 패밀리 전체 폐기**(전 세션 로그아웃).
  - 저장: `refresh:{tokenId}` → `{ userId, familyId, rotatedFrom, exp }`, TTL = refresh 수명(예: 14일).
- **전달**: refresh token은 `httpOnly` `Secure` `SameSite` 쿠키, access token은 메모리/Authorization 헤더.

### 3) 감사·이력 (Postgres)

영속·감사성 데이터만 관계형으로:

- `users(id, email, password_hash NULLABLE, created_at, ...)` — 소셜 전용 사용자는 password_hash null
- `oauth_identities(user_id, provider, provider_user_id, ...)`
- `token_families(id, user_id, created_at, revoked_at, revoke_reason)` — 재사용 탐지 추적
- `auth_events(id, user_id, type, ip, user_agent, family_id, created_at)` — 로그인/회전/폐기 이력

## OAuth 2.1 준수 포인트 (면접 대비)

2.1은 2.0의 안전하지 않은 부분을 제거하고 모범사례를 의무화한 통합본. 이 설계가 충족하는 항목:

- **모든 Authorization Code 플로우에 PKCE 의무** (public/confidential 무관)
- **Implicit grant, ROPC(Resource Owner Password Credentials) grant 폐기** — 사용 안 함
- **리다이렉트 URI 정확 일치(exact match)**
- **리프레시 토큰 회전 + 재사용 탐지**

## 대안 (검토 후 비채택)

- **Refresh를 Redis 단독**: 빠르고 TTL 자동·구현 깔끔하나 영속성 약함(재시작 시 전 세션 풀림) + 감사 이력 남기기 불리. → 빠른 검증부만 채택.
- **Refresh를 Postgres 단독**: 영속·감사에 강하나 조회 느리고 만료 cleanup 잡 필요. → 감사 데이터만 채택.
- **매니지드(Firebase Auth)**: 이메일/소셜 기준 MAU 5만까지 무료라 비용은 문제없음. 그러나 **백엔드 역량 증명이라는 목적과 어긋남**(Firebase SDK 연동으로만 보임). + 전화 인증·SAML은 유료. → "검토했으나 주축으로 안 씀"으로 기록. 향후 비교 데모로만 활용 가능.

## 트레이드오프 (감수하는 것)

- 직접 구현은 매니지드보다 **구현·보안 책임이 크다**(토큰 회전·재사용 탐지·쿠키 보안을 직접 맞춰야 함). → 그게 바로 증명하려는 역량이므로 감수.
- 하이브리드 저장은 **두 저장소를 동기화**해야 함(Redis 회전 상태 ↔ Postgres 감사). → 장점(빠른 검증 + 영속 감사)을 위해 수용.

## 한 줄 요약 (면접용)

> "직접 구현으로 인증의 밑바닥(argon2id, JWT access + 회전 refresh, 재사용 탐지)을 다뤘고, OAuth 2.1(PKCE·exact redirect·회전)로 소셜 로그인을 통합했다. 저장은 하이브리드 — 빠른 검증은 Redis, 영속 감사는 Postgres. 매니지드(Firebase)는 무료지만 백엔드 역량 증명 목적과 어긋나 비교 대상으로만 뒀다."
