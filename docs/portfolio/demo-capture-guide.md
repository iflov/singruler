# 데모 캡처 가이드

목표: 개별 기능 클립이 아니라 하나의 연속된 이야기를 캡처한다.

> 로그인 → 업로드 → 지표 → 약점 플래그 → KB citation RAG 피드백 → 추세 뷰.

## 현재 캡처 상태

- 공개 GKE URL: 대기.
- 루트 README URL 필드: 배포 확정 전까지 placeholder.
- GKE worker-rag 배포 매니페스트: 대기.
- 웹 UI는 현재 로그인·세션·추세를 커버. 업로드와 피드백 카드 캡처는 `assets/demo.gif`를 완성으로 보기 전에 최종 UI나 임시 통제 데모 화면이 필요하다.
- 이번 문서 작업 중 로컬 환경에 `mmdc`·`ffmpeg`·`gitleaks`가 없어, 미디어 생성과 바이너리 시크릿 스캔은 수동 후속 작업으로 남는다.

## 캡처 전 체크리스트

- [ ] 개인 이메일이나 운영 신원이 아닌 별도 테스트 계정 사용.
- [ ] 개인 북마크·확장·저장된 자격증명이 보이지 않는 새 브라우저 프로필 사용.
- [ ] DevTools와 모든 네트워크/헤더 뷰 닫기.
- [ ] JWT, 쿠키, API 키, DB URL, GCS 버킷 내부, 터미널 프롬프트가 보이지 않는지 확인.
- [ ] 데모 오디오는 서비스 소유자가 직접 녹음. 외부 곡이나 저작권 있는 반주 사용 금지.
- [ ] 개인 정보가 드러나지 않는 짧은 파일명 사용, 예: `demo-self-recording.wav`.
- [ ] 느린 최초 셋업이 GIF에 나오지 않도록, 녹화 전 업로드·분석·피드백 흐름을 한 번 실행.

## 시나리오

목표 길이: 45초 이하.

1. 로그인 화면, 3~5초.
2. 직접 녹음한 오디오 업로드 및 세션 생성 확인, 5~10초.
3. 분석된 지표 표시: `pitch_stability_cents`, `f0_min_hz`, `f0_max_hz`, `longest_sustain_s`, 5~10초.
4. `weakness_flags`와 KB citation 최소 1개가 붙은 RAG 피드백 카드 표시, 10~15초.
5. 세션 간 추세 차트 표시, 5~10초.

내레이션은 한 문장을 유지한다: "녹음이 객관 지표가 되고, 지표가 약점 플래그가 되며, 플래그가 citation KB 가이드를 검색한다."

## 로컬 스모크 셋업

핵심 API/오디오 스택:

```bash
cp .env.example .env
docker compose up -d --build
curl http://localhost:3000/v1/system/health
```

정적 웹 프리뷰:

```bash
cd apps/web
corepack yarn install
NEXT_PUBLIC_API_BASE_URL=http://localhost:3000 corepack yarn dev
```

Fake provider로 RAG 워커 원샷 실행:

```bash
python3 -m venv .venv-worker-rag
. .venv-worker-rag/bin/activate
pip install -r worker-rag/requirements.txt
PYTHONPATH=worker-rag WORKER_RAG_FAKE_PROVIDERS=1 WORKER_ONCE=true python -m worker_rag
```

## MP4를 GIF로 변환

먼저 브라우저 MP4를 녹화한 뒤 ffmpeg로 변환:

```bash
ffmpeg -i demo.mp4 -vf "fps=12,scale=1280:-1:flags=lanczos,palettegen" /tmp/singruler-palette.png
ffmpeg -i demo.mp4 -i /tmp/singruler-palette.png -filter_complex "fps=12,scale=1280:-1:flags=lanczos[x];[x][1:v]paletteuse" docs/portfolio/assets/demo.gif
ls -lh docs/portfolio/assets/demo.gif
```

GIF가 10MB보다 크면 더 짧은 컷이나 낮은 스케일을 쓰거나, MP4 링크를 게시하고 저장소에는 스크린샷만 둔다.

## 캡처 후 시크릿 스캔

우선:

```bash
gitleaks detect --source docs/portfolio/assets/
```

수동 폴백:

```bash
strings docs/portfolio/assets/demo.gif | rg "eyJ|postgres://|postgresql://|BEGIN PRIVATE|AIza|@|singruler-[a-z0-9-]+"
strings docs/portfolio/assets/screenshot-dashboard.png | rg "eyJ|postgres://|postgresql://|BEGIN PRIVATE|AIza|@|singruler-[a-z0-9-]+"
strings docs/portfolio/assets/screenshot-feedback.png | rg "eyJ|postgres://|postgresql://|BEGIN PRIVATE|AIza|@|singruler-[a-z0-9-]+"
```

매치가 하나라도 있으면 리뷰 전까지 블로커로 취급한다.

## 정리 (Teardown)

- [ ] 로컬 캡처 서비스 중지: 스택이 더 필요 없으면 `docker compose down`.
- [ ] GKE 캡처의 경우 `analysis:jobs`·`feedback:jobs`에 데모 전용 잡이 남아있지 않은지 확인.
- [ ] 캡처 후 데모 전용 워커 용량 축소 또는 제거.
- [ ] `docs/portfolio/assets/` 아래에는 정제된 미디어만 유지.
- [ ] 공개 URL과 미디어가 검증된 후에만 루트 README placeholder 교체.
