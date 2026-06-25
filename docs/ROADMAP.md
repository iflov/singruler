# ROADMAP — vocal-log (배포까지)

> 원칙: **매주 배포된 무언가가 있어야 한다.** 1차는 단순하게, 2차에 고도화(노드 풀·ArgoCD·트레이싱). 메인 학습(코테·시스템디자인)과 병행하므로 범위가 넘치면 잘라낸다(MVP 우선).

## Week 1 — 골격 + 수직 슬라이스 (인증→업로드→지표 1개→배포)

- [ ] barebones 클론 → DB를 **MariaDB→Postgres+pgvector** 교체(ADR-005)
- [ ] Terraform로 GKE Standard 단일 노드풀 + GCS 버킷 + Artifact Registry 생성(ADR-001/010)
- [ ] Postgres(StatefulSet+PVC) + redis-queue + redis-session 배포(ADR-005)
- [ ] 인증 1차: 이메일/비밀번호 + JWT access + refresh(Redis 회전)(ADR-007)
- [ ] 업로드: Signed URL 발급 → GCS 직접 업로드 → 세션 생성 + analysis:jobs 적재(ADR-003/006)
- [ ] Python 워커 스텁: duration_s·voiced_ratio만 → session_metrics 저장 → ack
- [ ] CI: GitHub Actions(lint→test→빌드→Artifact Registry), CD: kubectl apply
- [ ] **배포**: 실 URL에서 업로드 1회 성공

## Week 2 — 진짜 오디오 지표 + 추세 차트 + 관측성

- [ ] pYIN f0 + pitch_stability·f0_min/max·dynamic_range·longest_sustain(ADR-004)
- [ ] 합성 신호 단위 테스트(교체 트리거 측정 기반)
- [ ] weakness_flags 규칙 + 임계값 1차 보정
- [ ] Next.js 정적 SPA: 추세 차트(Recharts) + 세션 목록 → GCS 호스팅(ADR-011)
- [ ] Prometheus+Grafana+Loki 배포, 큐 길이·잡 처리량·API 응답시간 대시보드(ADR-009)
- [ ] **배포** 갱신

## Week 3 — RAG 피드백 + OAuth 2.1

- [ ] 보컬 기법 KB 5~10개(Obsidian) → 청킹 → OpenAI 임베딩 → pgvector(ADR-008)
- [ ] RAG 워커: weakness_flags → 하이브리드 검색(벡터+pg_trgm) → Gemini(Vertex) 피드백(citation)
- [ ] 할루시네이션 가드: 유사도 임계값 미만 시 LLM 스킵
- [ ] OAuth 2.1 구글 로그인(PKCE) → 자체 토큰 통합(ADR-007)
- [ ] 피드백 카드 + 인용 표시(프론트)
- [ ] **배포** 갱신

## Week 4 — 고도화 + 하드닝 + 포트폴리오

- [ ] 세션 저널 + 자연어 Q&A(RAG+SQL 라우팅)
- [ ] **2차 고도화(택1~2)**: Spot worker 풀 분리(taint/toleration) / CD를 ArgoCD GitOps로 전환
- [ ] rate limit, 오디오 Lifecycle 자동 삭제, pg_dump→GCS 백업 CronJob
- [ ] README + 아키텍처 다이어그램 + 데모 영상
- [ ] **포트폴리오 문서**(생각등대 템플릿): 아키텍처→문제→해결→트레이드오프→결과. ADR 11개가 트레이드오프 섹션 원본.

## 절대 안 자르는 것
인증 → 업로드 → 지표 → 약점 → RAG 근거 피드백 한 줄 + **GKE 실 URL 배포**.

## 잘라낼 수 있는 것 (시간 부족 시)
자연어 Q&A → 저널 → 비브라토 정밀 → ArgoCD/Spot 풀(2차는 여지로). 트레이싱은 처음부터 보류.
