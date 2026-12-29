# ROADMAP — vocal-log

> **2026-12-29 변경**: 공개 배포를 접고 로컬 Docker Compose 실행을 기준으로 한다([ADR-001 개정](adr/ADR-001-deployment-orchestration.md)). 아래 `[접음]` 항목은 하지 않으며, 공개 주소가 다시 필요해지면 새로 정한다.

> 원칙: **매주 로컬에서 끝까지 동작하는 무언가가 있어야 한다.** 1차는 단순하게, 2차에 고도화. 메인 학습(코테·시스템디자인)과 병행하므로 범위가 넘치면 잘라낸다(MVP 우선).

## Week 1 — 골격 + 수직 슬라이스 (인증→업로드→지표 1개)

- [x] barebones 클론 → DB를 **MariaDB→Postgres+pgvector** 교체(ADR-005)
- [접음] Terraform로 GKE Standard 단일 노드풀 + GCS 버킷 + Artifact Registry 생성 — GCS와 기존 클러스터 대상 구성까지 작성
- [x] Postgres(StatefulSet+PVC) + redis-queue + redis-session 매니페스트(ADR-005)
- [x] 인증 1차: 이메일/비밀번호 + JWT access + refresh(Redis 회전)(ADR-007)
- [x] 업로드: Signed URL 발급 → GCS 직접 업로드 → 세션 생성 + analysis:jobs 적재(ADR-003/006)
- [x] Python 워커: pYIN 지표·약점 → session_metrics/weakness_flags 저장 → ack
- [x] CI: GitHub Actions lint/test/build/image build
- [x] **배포**: 실 URL에서 업로드 1회 성공 — 2026-07-13 공개 GKE 환경에서 검증, 지금은 운영하지 않음

## Week 2 — 진짜 오디오 지표 + 추세 차트 + 관측성

- [x] pYIN f0 + pitch_stability·f0_min/max·dynamic_range·longest_sustain(ADR-004)
- [x] 합성 신호 단위 테스트(교체 트리거 측정 기반)
- [x] weakness_flags 규칙 + 임계값 1차 보정
- [x] Next.js 정적 SPA: 회원가입·업로드·세션·피드백/citation·추세
- [x] Prometheus+Grafana+Loki 로컬/매니페스트, 두 queue·audio·API 기본 대시보드
- [접음] **배포** 갱신

## Week 3 — RAG 피드백 + OAuth 2.1

- [x] 자체 작성 demo KB 4개 → 청킹 → 임베딩 → pgvector(ADR-008); 실제 개인 KB 평가는 대기
- [x] RAG 워커: weakness_flags → 하이브리드 검색(벡터+pg_trgm) → Gemini(Vertex) 피드백(citation)
- [x] 할루시네이션 가드: 유사도 임계값 미만 시 LLM 스킵
- [x] OAuth 2.1 구글 로그인(PKCE) → 자체 토큰 통합(ADR-007); 실 provider smoke 대기
- [x] 피드백 카드 + 인용 표시(프론트)
- [접음] **배포** 갱신

## Week 4 — 고도화 + 하드닝 + 포트폴리오

- [ ] 세션 저널 + 자연어 Q&A(RAG+SQL 라우팅)
- [접음] **2차 고도화(택1~2)**: Spot worker 풀 분리(taint/toleration) / CD를 ArgoCD GitOps로 전환
- [x] rate limit, 오디오 Lifecycle, pg_dump→GCS 백업 CronJob 선언; 복원 연습은 2026-07-13에 공개 환경에서 완료(백업은 로컬에서 돌지 않음)
- [ ] README + 실제 아키텍처 다이어그램 완료, 데모 영상은 로컬에서 캡처 대기
- [x] **포트폴리오 문서**: 아키텍처→문제→해결→트레이드오프→검증·위험

## 절대 안 자르는 것

인증 → 업로드 → 지표 → 약점 → RAG 근거 피드백 한 줄이 **로컬 Compose에서 끝까지 동작**하는 것.

## 잘라낼 수 있는 것 (시간 부족 시)

자연어 Q&A → 저널 → 비브라토 정밀. 트레이싱은 처음부터 보류.
