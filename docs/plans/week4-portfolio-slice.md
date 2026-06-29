# Plan — Week4 Slice: README 갱신 + 아키텍처 다이어그램 + 데모 캡처 + 포트폴리오 서사 문서

> Status: **DRAFT (pending approval)** — 실행 승인 전까지 소스 코드 변경 없음. 산출물은 전부 문서·미디어다.
> Scope: ROADMAP Week 4의 "README + 아키텍처 다이어그램 + 데모 영상 + 포트폴리오 문서(생각등대 템플릿)" 항목.
> 선행 의존: Week 1(업로드 슬라이스, `docs/plans/week1-upload-slice.md`) · Week 2(pYIN 오디오 지표, `docs/plans/week2-audio-metrics-slice.md`) · Week 3(RAG 피드백 + OAuth 2.1) 구현 완료 및 실 GKE URL 배포. 데모 캡처는 실 배포 후 진행하고, README의 실 URL 칸은 배포 확정 시점에 채운다.

---

## 목표 한 줄

최상위 README를 처음 보는 면접관이 30초 안에 "무엇을, 어떻게 만들었는지" 파악하고 로컬 기동까지 재현할 수 있도록 갱신하고, **ADR·ARCHITECTURE를 단일 진실원으로 인용하는 아키텍처 다이어그램**(Mermaid 소스 + 렌더)과 **"업로드 → 지표 → 약점 → RAG 피드백" 한 줄 서사 데모 영상**, 그리고 생각등대 템플릿(아키텍처 → 문제 → 해결 → 트레이드오프 → 결과) 기반 포트폴리오 서사 문서를 완성한다. ADR 11개가 트레이드오프 섹션 원본이다.

---

## RALPLAN-DR Summary

### Principles

1. **ADR·ARCHITECTURE = 단일 진실원**: 다이어그램·README·서사 문서가 ADR과 어긋나면 리뷰어가 신뢰를 잃는다. 다이어그램 소스 파일과 서사 문서는 ADR을 직접 인용(파일명 링크)하고, 변경 시 ADR을 먼저 갱신한 뒤 문서에 반영하는 절차를 명시한다.
2. **한 줄 서사 유지**: "오디오 지표 데모"와 "RAG 피드백 데모"가 분리된 두 개 데모로 보이지 않도록 **"업로드 → 지표 → 약점 → RAG KB 근거 피드백" 한 흐름**을 데모 시나리오와 서사 문서 모두에서 관철한다.
3. **시크릿/개인정보 노출 금지**: 데모 스크린샷·녹음에 JWT 토큰·API 키·이메일 주소·실 URL 시크릿이 포함되지 않도록 캡처 전 체크리스트를 작업 순서에 박는다.
4. **저작권 가드레일 유지**: 데모용 음원도 본인 녹음만. 외부 음원을 데모에 쓰지 않는다(AGENTS.md §5 가드레일).
5. **비용/teardown 명시**: 데모 환경은 실 GKE 클러스터이므로 캡처 후 불필요한 리소스를 정리하는 절차를 포함한다.

### Decision Drivers (top 3)

1. **다이어그램 드리프트 차단**: ADR이 바뀌면 다이어그램이 자동으로 알아채지 못한다 → Mermaid 소스를 ADR과 동일 저장소에 두고, 각 노드·엣지에 ADR 번호를 주석으로 박아 변경 추적을 가능하게 한다.
2. **시크릿 노출**: 데모 GIF/영상을 찍을 때 DevTools Network 탭·헤더·쿠키가 노출될 수 있다 → 별도 테스트 계정·브라우저 프로필·개인정보 마스킹 체크리스트를 정한다.
3. **서사 파편화**: ADR이 11개라 트레이드오프 섹션이 나열로 흐를 위험 → ADR을 "결정 축"(비용·운영 경험·측정 후 결정·단계적 진화) 4개로 묶어 서사를 응집한다.

### Viable Options

**O-다이어그램 도구**

- **(A, 채택) Mermaid 소스(`.mmd`) + 렌더 이미지(PNG/SVG)**: 소스가 텍스트라 PR diff 가능, GitHub README에서 소스 블록으로 인라인 렌더도 됨. 렌더는 `mmdc`(mermaid-js/mermaid-cli) 또는 VS Code 익스텐션으로 PNG 추출.
- **(B, 폴백) draw.io XML + 렌더**: 시각적 자유도 높으나 XML diff 불투명, 도구 의존. 소스가 텍스트 기반이 아니라 PR 리뷰에 불리.
- **(C, 비채택) 온라인 SaaS(Lucidchart 등)**: 소스 저장소 외부에 남아 버전 추적 불가.

→ **채택: A. ARCHITECTURE.md의 기존 Mermaid 블록을 소스 오브 트루스로 삼고, 독립 `.mmd` 파일로 추출 + 렌더 PNG를 README에 링크.**

**O-데모 미디어 형식**

- **(A, 채택) 스크린 녹화 GIF(≤60초) + 스크린샷 3~5장**: GIF는 README에 인라인 임베드 가능. 별도 플레이어 불필요. MP4 링크(YouTube/별도 호스팅)는 선택적 추가.
- **(B, 보조) MP4 영상(YouTube Private/Unlisted)**: 영상 길이 제한 없음. GIF를 1차로 만들고 내레이션이 필요하면 MP4를 추가.

→ **채택: GIF(1차) + MP4 링크(선택)**. README에 GIF를 임베드하고, 면접 제출 시 MP4 URL을 첨부.

---

## 포트폴리오 서사 구조 정의 (생각등대 템플릿 매핑)

서사 문서(`docs/portfolio/portfolio-narrative.md`)의 5개 섹션과 각 원본 소스:

| 섹션                | 내용                                                                                                  | 소스                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| **1. 아키텍처**     | 전체 컴포넌트 구조·흐름 한눈에 보기                                                                   | `docs/ARCHITECTURE.md` §1-§2                        |
| **2. 문제**         | 코인노래방 녹음의 분석 어려움, 원곡 채점 불가, 자기 추세 필요성, 멀티유저 공개 서비스 제약(비용·보안) | `docs/ARCHITECTURE.md` §3, ADR 컨텍스트들           |
| **3. 해결**         | "업로드 → pYIN 지표 → 약점 → RAG KB citation 피드백" 한 줄 흐름 + 각 레이어 결정                      | `docs/ARCHITECTURE.md` §2                           |
| **4. 트레이드오프** | ADR 11개를 4개 결정 축으로 묶어 인용                                                                  | `docs/adr/ADR-001`~`ADR-011` (각 "한 줄 요약" 필드) |
| **5. 결과**         | 실 URL 배포 확인, 지표 데모, RAG 피드백 데모, GKE 운영 학습                                           | 실 배포 결과 + 데모 미디어                          |

**트레이드오프 섹션 4개 결정 축** (ADR 파편화 방지):

- **비용 방어**: GKE Standard(ADR-001) · self-host Postgres+Redis(ADR-005) · Next.js 정적 export(ADR-011) · Gemini Flash 비용통제(ADR-008)
- **운영 경험 증명**: GKE Standard vs Autopilot(ADR-001) · 직접 인증 구현 vs Firebase(ADR-007) · Terraform IaC + ArgoCD GitOps(ADR-010) · Prometheus·Grafana·Loki self-host(ADR-009)
- **측정 후 결정(교체 트리거)**: pYIN → CREPE(ADR-004) · OpenAI 임베딩 → BGE-M3/Solar(ADR-008) · self-host DB → Cloud SQL(ADR-005)
- **적정 규모(안 쓴 것의 논리)**: RabbitMQ 비채택(ADR-003) · ElasticSearch 비채택(ADR-008) · SSR 비채택(ADR-011) · 트레이싱 보류(ADR-009)

---

## 단일 진실원 계약면 (4곳 — 드리프트 차단)

아키텍처 관련 정보가 바뀔 때 반드시 동기화해야 하는 지점:

1. **ADR 본문** (`docs/adr/ADR-0XX-*.md`) — 모든 기술 결정의 정본. 변경 시 여기를 먼저.
2. **`docs/ARCHITECTURE.md`** — ADR 결정을 시스템 흐름으로 조합. ADR 변경 후 여기를 갱신.
3. **`docs/portfolio/architecture-diagram.mmd`** — ARCHITECTURE.md의 Mermaid 블록을 독립 추출. 각 노드·엣지에 `%% ADR-00X` 주석 부착.
4. **`README.md`** (최상위) — architecture-diagram.png 링크 + 아키텍처 요약 한 단락.

→ 포트폴리오 서사(`portfolio-narrative.md`)는 위 4곳을 **인용(링크)** 하되 재정의하지 않는다. 서사 문서가 독립적으로 수치·구조를 정의하면 즉시 드리프트 발생.

---

## 산출물 · 변경/추가 파일

### A. 최상위 README (`README.md`)

현재 `README.md`는 한 줄(`# singruler`)만 존재. 다음 섹션을 순서대로 작성:

1. **프로젝트 한 줄 + 배지** — "코인노래방 녹음 → 객관 지표 시계열 + RAG 근거 피드백" + GitHub Actions CI 배지 + 실 URL 링크.
2. **아키텍처 다이어그램 인라인** — `docs/portfolio/architecture-diagram.png` 링크 (또는 Mermaid 소스 블록 직접 삽입).
3. **핵심 흐름 3줄** — 업로드 → pYIN 분석 → RAG 피드백.
4. **빠른 시작 (로컬)** — `docker compose up -d` → `pnpm --filter api start:dev` → `python -m apps.worker_audio` 순서. 전제 조건(Docker, pnpm, Python 3.11+, `.env` 복사) 명시.
5. **GKE 배포 요약** — Terraform apply → kubectl apply (또는 ArgoCD 동기화) 한 단락.
6. **기술 스택 표** — `docs/STACK_RATIONALE.md` 요약을 README에 인라인.
7. **ADR 링크** — "결정 근거 전체는 [docs/adr/README.md](docs/adr/README.md)."
8. **데모 GIF** — `docs/portfolio/assets/demo.gif` 임베드.

### B. 아키텍처 다이어그램

**`docs/portfolio/architecture-diagram.mmd`** (Mermaid 소스)

- `docs/ARCHITECTURE.md` §1의 기존 flowchart를 추출하되, 각 노드·엣지에 `%% ADR-00X` 주석 부착.
- 클라이언트 → GCS Signed URL → GKE(API → redis-queue → Python 워커 → pgvector → RAG 워커 → Vertex AI) → 프론트 조회 흐름 전체 포함.
- Spot worker 풀(2차) 명시, OpenAI 임베딩·Vertex AI 생성 분리 노드 표시.

**`docs/portfolio/architecture-diagram.png`** (렌더)

- `mmdc -i architecture-diagram.mmd -o architecture-diagram.png` 로 생성.
- 렌더 명령을 `docs/portfolio/README.md` 또는 주석에 기록해 재현 가능하게.

### C. 데모 캡처 절차 문서 + 자산

**`docs/portfolio/demo-capture-guide.md`**
데모 캡처 전 체크리스트와 시나리오:

- 체크리스트:
  - [ ] 별도 테스트 계정 사용 (본인 이메일·실 계정 아님)
  - [ ] 브라우저 DevTools 닫기 (Network 탭·헤더 노출 방지)
  - [ ] JWT 토큰·API 키·GCS 버킷 이름·실 DB URL이 화면에 없는지 확인
  - [ ] 데모용 음원 = 본인 직접 녹음 (외부 음원 금지)
  - [ ] 캡처 후 `gitleaks` 또는 수동 스캔으로 이미지/GIF에 시크릿 문자열 없는지 검토
- 시나리오 (한 흐름):
  1. 회원가입/로그인 화면 (3~5초)
  2. 녹음 파일 업로드 → 세션 생성 (5~10초)
  3. 분석 완료 후 지표 화면 (pitch_stability_cents·f0_min/max·longest_sustain_s 차트, 5~10초)
  4. weakness_flags + RAG 피드백 카드 (KB citation 포함, 10~15초)
  5. 추세 차트 (복수 세션 시계열, 5~10초)
  - 총 GIF 길이: **45초 이내**
- 캡처 도구: macOS 기준 `ScreenToGif` 대신 `ffmpeg` + 브라우저 내장 화면 녹화 → MP4 → GIF 변환 명령 기록.

**`docs/portfolio/assets/`**

- `demo.gif` — 위 시나리오 캡처 결과.
- `screenshot-dashboard.png` — 추세 차트 단독 스크린샷.
- `screenshot-feedback.png` — RAG 피드백 카드 스크린샷.
- (선택) `demo-video-url.txt` — MP4 YouTube URL.

### D. 포트폴리오 서사 문서

**`docs/portfolio/portfolio-narrative.md`**
생각등대 템플릿 5개 섹션 전문. 각 섹션 작성 기준:

**§1 아키텍처**

- 시스템 전체 컴포넌트 한 단락 + `architecture-diagram.png` 인라인.
- "클라이언트 → GCS → GKE → Vertex AI / OpenAI" 외부 의존성과 GKE 내부 배치를 구분.
- 출처: `docs/ARCHITECTURE.md` §1-§2 인용.

**§2 문제**

- 코인노래방 녹음을 어떻게 분석할 것인가: 원곡 멜로디 없음 → 자기 추세 비교.
- 멀티유저 공개 서비스로서의 제약: 비용 ₩10만/월, 사용자 데이터 격리, 외부 음원 저작권.
- RAG 피드백의 신뢰성: 근거 없으면 LLM 호출 스킵("할루시네이션 방어").

**§3 해결**

- 업로드 → pYIN(ADR-004) 지표 추출 → weakness_flags → RAG(pgvector + pg_trgm 하이브리드, ADR-008) → Gemini Flash citation 피드백.
- 각 레이어를 한 문단으로. 두 개 분리 데모가 아니라 **하나의 분석 파이프라인**임을 강조.

**§4 트레이드오프** (ADR 11개 → 4개 축으로 매핑)

- 비용 방어 축 / 운영 경험 증명 축 / 측정 후 결정 축 / 적정 규모(안 쓴 것) 축.
- 각 ADR의 "한 줄 요약(면접용)" 필드를 인용.
- **ADR 나열이 아니라 축별 서사 단락** (나열이면 리뷰어가 읽기 싫어함).

**§5 결과**

- 실 URL 배포 확인 스크린샷 + 지표 데모 + RAG 피드백 카드 데모.
- 학습: GKE 운영(노드 풀·HPA·Spot), Redis Streams Node↔Python, pgvector 하이브리드 검색, 인증 직접 구현(argon2id·회전·재사용탐지).
- 수치가 있으면 기록(분석 평균 지연, 피드백 1건 비용 ~₩1, 클러스터 월 비용 ≈₩95k 등).

### E. `docs/portfolio/README.md` (인덱스)

포트폴리오 폴더 내 산출물 목록 + 다이어그램 렌더 재현 명령 1줄.

---

## 작업 순서

1. **단일 진실원 감사**: `docs/ARCHITECTURE.md` · ADR 11개를 통독하며 현재 구현(Week 1~3 슬라이스 결과)과 일치하는지 확인. 불일치 항목 목록화 → ADR/ARCHITECTURE 선 갱신 후 문서 작업 시작.
2. **`docs/portfolio/` 폴더 생성 + 인덱스**: `docs/portfolio/README.md`(렌더 명령 포함) + `docs/portfolio/assets/` 빈 폴더.
3. **아키텍처 다이어그램 소스**: `architecture-diagram.mmd` 작성 (ADR 주석 포함) → `mmdc` 또는 VS Code로 PNG 렌더 → `architecture-diagram.png`.
4. **최상위 README.md 갱신**: 섹션 A 전부(한 줄 소개 → 다이어그램 → 핵심 흐름 → 빠른 시작 → GKE 배포 → 스택 표 → ADR 링크 → 데모 GIF 플레이스홀더).
   - 빠른 시작 절차를 **실제로 따라가며 재현** 확인(로컬 docker compose 기동 테스트).
5. **데모 캡처 준비**: `demo-capture-guide.md` 작성 (체크리스트 + 시나리오 + 캡처 명령).
   - 전제: Week 1~3 구현 + 실 GKE 배포 완료. 미완료이면 로컬 docker compose 환경으로 임시 캡처하고 "실 URL 데모 교체 예정" 표시.
6. **데모 캡처 실행**: 체크리스트 점검 → 시나리오 녹화 → GIF 변환 → `assets/` 저장 → 시크릿 스캔.
7. **포트폴리오 서사 문서**: `portfolio-narrative.md` 작성 (§1~§5 전부).
   - 트레이드오프 섹션: ADR "한 줄 요약" 필드를 직접 인용 후 4개 축으로 재구성.
8. **최종 검증**: Acceptance Criteria 전부 수작업 체크. README 빠른 시작 재현, 다이어그램 ADR 일치, 시크릿 스캔, 한 줄 서사 흐름 확인.

---

## 리스크 / 완화

| 리스크                                                    | 심각도 | 완화                                                                                                                                          |
| --------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **다이어그램 드리프트**: diagram이 ADR과 어긋남           | HIGH   | `.mmd` 각 노드에 `%% ADR-00X` 주석 → 변경 추적. 서사 문서가 ADR을 인용(링크)하되 재정의 안 함. 단일 진실원 감사(작업 순서 1단계)를 먼저 수행. |
| **시크릿/개인정보 노출**: 데모 GIF에 토큰·이메일·URL 노출 | HIGH   | 별도 테스트 계정 + DevTools 닫기 + `demo-capture-guide.md` 체크리스트 필수. 캡처 후 `gitleaks` 또는 수동 문자열 검색으로 스캔.                |
| **데모 데이터 저작권**: 외부 음원 사용                    | HIGH   | 가드레일(AGENTS.md §5) 재확인. 데모용 음원 = 본인 직접 녹음만. 체크리스트에 항목 추가.                                                        |
| **서사 파편화**: ADR 11개 나열로 전락                     | MED    | 트레이드오프 섹션을 4개 결정 축으로 먼저 구조화 후 작성. ADR 나열표 금지.                                                                     |
| **실 URL 미배포 시 데모 불가**                            | MED    | 로컬 docker compose 환경으로 임시 캡처하고 "실 URL 교체 예정" 명시. README 실 URL 칸을 `<!-- TODO: 배포 후 채울 것 -->` placeholder로 표시.   |
| **GIF 용량 과다**: GitHub README 렌더 지연                | LOW    | GIF는 45초 이내, 720p, 팔레트 최적화(`ffmpeg -vf palettegen/paletteuse`). 용량이 10MB 초과하면 MP4 링크만 제공.                               |
| **데모 환경 비용/teardown 누락**                          | LOW    | 캡처 완료 후 불필요 Spot 노드 drain + 잡 대기 없으면 노드 풀 scale-to-0 확인. teardown 체크리스트를 `demo-capture-guide.md`에 포함.           |

---

## 검증 방법

1. **README 빠른 시작 재현**: `docker compose up -d` → `pnpm --filter api start:dev` → `python -m apps.worker_audio` → `curl localhost:3000/health` 정상 응답 확인. 지시대로 따라가되 문서에 없는 단계가 필요하면 README 수정.
2. **다이어그램 ADR 일치 점검**: `architecture-diagram.mmd` 의 모든 컴포넌트·엣지가 ADR 결정과 일치하는지 ADR README 목록과 1:1 대조.
3. **시크릿 스캔**: `demo.gif`·스크린샷 파일에 대해 `gitleaks detect --source docs/portfolio/assets/` 또는 수동 확인. 토큰 패턴(`eyJ`), 이메일, GCS 버킷 이름, DB URL 없는지 체크.
4. **서사 한 줄 흐름 확인**: `portfolio-narrative.md` §3 해결 섹션이 "업로드 → 지표 → 약점 → RAG 피드백" 한 흐름으로 서술되는지 검토. 두 개 파이프라인처럼 읽히면 재작성.
5. **저작권 확인**: 데모 녹음 파일이 본인 직접 녹음임을 확인 (`demo-capture-guide.md` 체크리스트 완료 확인).
6. **GIF 용량 확인**: `ls -lh docs/portfolio/assets/demo.gif` — 10MB 미만.

---

## Acceptance Criteria (testable)

- [ ] **README 재현**: `docs/AGENTS.md` §9 명령어로 로컬 기동이 README 빠른 시작 절차 그대로 재현됨(추가 단계 없음).
- [ ] **다이어그램 ADR 일치**: `architecture-diagram.mmd` 의 노드·엣지 전부에 `%% ADR-00X` 주석이 있고, 해당 ADR에 그 컴포넌트·연결이 명시되어 있음.
- [ ] **시크릿 스캔 통과**: `docs/portfolio/assets/` 산출물에서 JWT(`eyJ` 접두사)·API 키 패턴·이메일 주소·GCS 버킷 이름·DB 연결 문자열 미노출.
- [ ] **저작권 준수**: 데모 음원이 본인 직접 녹음이며 외부 음원 미사용. `demo-capture-guide.md` 체크리스트 완료 확인.
- [ ] **데모 한 줄 서사**: GIF 시나리오가 "로그인 → 업로드 → 지표 → RAG 피드백" 한 흐름 45초 이내.
- [ ] **서사 응집**: `portfolio-narrative.md` 트레이드오프 섹션이 4개 결정 축으로 구성되고, ADR 11개가 각 축에 1개 이상 인용됨.
- [ ] **GIF 용량**: `demo.gif` 파일 크기 10MB 미만.
- [ ] **README 배지**: CI 배지(`GitHub Actions`) + 실 URL 링크(또는 placeholder)가 최상위 README에 있음.
- [ ] **소스 참조 일관성**: 서사 문서와 README가 독립적 수치·구조를 재정의하지 않고 ADR/ARCHITECTURE를 링크로 인용함.
- [ ] **Teardown 확인**: 데모 캡처 후 `demo-capture-guide.md` teardown 체크리스트 완료(불필요 노드 정리).

---

## 참조 슬라이스 (서사가 인용하는 결과물)

- `docs/plans/week1-upload-slice.md` — 업로드 파이프라인(Signed URL·Redis Streams·세션 생성)
- `docs/plans/week2-audio-metrics-slice.md` — pYIN 지표 추출(PitchExtractor 포트·교체 트리거·합성 신호 테스트)
- Week 3 슬라이스 (작성 예정) — RAG 피드백 + OAuth 2.1

---

## ADR (이 슬라이스)

- **Decision**: Mermaid(`.mmd`) 소스를 단일 진실원으로 삼은 아키텍처 다이어그램 + ADR 11개를 4개 결정 축(비용 방어·운영 경험·측정 후 결정·적정 규모)으로 묶은 포트폴리오 서사 문서 + 한 흐름 데모 GIF + 재현 가능한 README 갱신.
- **Drivers**: ADR·ARCHITECTURE를 단일 진실원으로 유지(드리프트 방지), 서사 응집(분리 데모 방지), 시크릿/저작권 가드레일 유지.
- **Alternatives considered**: draw.io(비채택 — XML diff 불투명), Lucidchart(비채택 — 저장소 외부), ADR 나열 트레이드오프(비채택 — 서사 파편화).
- **Consequences**: Mermaid 소스 파일이 유지 대상으로 추가, ADR 변경 시 diagram 동기화 절차 필요.
- **Follow-ups**: Week 4 고도화(Spot worker 풀·ArgoCD) 완료 후 다이어그램·README 재동기화. 실 URL 배포 완료 시 README placeholder 교체 + GIF 재촬영(필요 시).
