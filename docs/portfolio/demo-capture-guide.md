# 60~90초 데모 시나리오

목표는 기능 목록이 아니라 한 문장으로 이어지는 수직 흐름을 보여주는 것이다.

> "내 녹음이 객관 지표와 약점 플래그가 되고, 그 플래그가 실제 KB 출처가 붙은 연습 피드백으로 이어집니다."

## 캡처 전 gate

공개 환경은 지금 운영하지 않는다. 체크된 항목은 2026-07-13 공개 환경의 결과이며, 공개 URL로 캡처하려면 다시 배포한 뒤 모두 새로 확인한다.

- [x] 공개 web `https://singruler.8-233-110-30.sslip.io`와 API health `https://api.34-128-139-202.sslip.io/v1/system/health`가 HTTPS 200이다.
- [x] API, worker-audio, worker-rag, Postgres, Redis 2개가 Running이고 migration이 Completed다.
- [x] 공개 E2E에서 `range-expansion.md` KB citation 저장을 확인했다.
- [x] 공개 E2E 종료 후 `analysis:jobs`, `feedback:jobs` consumer group이 pending 0 / lag 0이다.
- [ ] 테스트 전용 계정과 직접 녹음한 5~10초 WAV를 사용한다.
- [ ] 브라우저에 개인 이메일, 토큰, DevTools, terminal, cloud project id가 보이지 않는다.
- [ ] 첫 실행 cold start를 피하려고 같은 흐름을 한 번 예열한다.
- [ ] 영상 시작 또는 캡션에서 RAG가 로컬 모델(bge-m3, Gemma 4 26B)인지 deterministic fake provider인지 밝힌다.

## 타임라인

|    시간 | 화면/행동                          | 설명                                                                           |
| ------: | ---------------------------------- | ------------------------------------------------------------------------------ |
|   0~8초 | 홈 → 회원가입 탭                   | "이메일 계정을 만들고 사용자별 데이터 격리를 시작합니다."                      |
|  8~18초 | 로그인 완료 → 세션 화면            | "refresh token은 httpOnly cookie로 회전하고 access token은 메모리에 둡니다."   |
| 18~32초 | 직접 녹음 WAV 선택 → 업로드        | "브라우저가 Signed URL로 GCS에 직접 올려 API가 큰 파일을 프록시하지 않습니다." |
| 32~47초 | `uploaded/processing` → `analyzed` | "Redis Streams를 통해 Python 워커가 pYIN 지표와 약점 플래그를 저장합니다."     |
| 47~62초 | 전체 지표·약점 카드                | pitch stability, F0 range, sustain, analyzer version과 evidence를 짚는다.      |
| 62~78초 | 피드백 생성 → citation 카드        | "검색 임계값과 citation 교집합을 통과한 KB 근거만 표시합니다."                 |
| 78~90초 | 추세 화면 또는 Grafana 1컷         | 세션 추세 또는 두 queue의 length/pending이 보이는 화면으로 끝낸다.             |

분석·피드백 polling이 길면 기다리는 장면을 빠르게 잘라내되, 상태 전환 자체는 숨기지 않는다.

2026-07-13 공개 E2E는 fake provider로 전체 13초 안에 완료됐다. 이는 회원가입부터 citation까지의 단일 실행 시간이며 provider p50/p95가 아니다. 당시 기록에 `gemini-2.5-flash` 모델 필드가 보이더라도 실제 Gemini 호출로 설명하지 않는다.

## 실패 시 보여줄 메시지

- 분석 실패: "분석에 실패했습니다. 잠시 후 다시 업로드해 주세요."
- 검색 근거 부족: `no_evidence` 본문과 출처 없음 상태.
- 네트워크/API 오류: 화면의 오류 문구를 보여주고 재시도한다. 성공한 것처럼 편집하지 않는다.

## 로컬 리허설

```bash
[ -f .env ] || cp .env.example .env
docker compose up -d --build
docker compose run --rm worker-rag python -c "from worker_rag.config import load_config; from worker_rag.reindex import run; print(run(load_config()))"

cd apps/web
NEXT_PUBLIC_API_BASE_URL=http://localhost:3000 corepack yarn dev
```

첫 줄은 `.env`가 없을 때만 새로 만들며, 새로 만든 `.env`로는 fake provider로 실행한다. 로컬 모델의 피드백을 캡처하려면 [worker-rag 로컬 모델 실행](../../worker-rag/README.md#로컬-모델-실행)을 따르고, 로컬 환경이라는 점을 화면이나 설명에 밝힌다.

## 미디어 생성

브라우저 화면을 1080p MP4로 먼저 녹화하고, 필요할 때만 GIF를 만든다.

```bash
ffmpeg -i demo.mp4 -vf "fps=12,scale=1280:-1:flags=lanczos,palettegen" /tmp/singruler-palette.png
ffmpeg -i demo.mp4 -i /tmp/singruler-palette.png -filter_complex "fps=12,scale=1280:-1:flags=lanczos[x];[x][1:v]paletteuse" docs/portfolio/assets/demo.gif
```

10MB를 넘으면 MP4 링크와 핵심 스크린샷을 README에 사용한다.

## 공개 전 확인

- `gitleaks detect --source docs/portfolio/assets/` 또는 `strings` 기반 수동 스캔.
- 이메일, JWT처럼 보이는 `eyJ`, DB/GCS URL, API key, private project id가 없어야 한다.
- 실제 공개 URL과 캡처 일자를 README에 기록한다.
- 배포를 중단했다면 README URL도 즉시 `미배포`로 되돌린다.

현재 상태: 데모 흐름은 준비됐지만 공개 환경은 운영하지 않으며 GIF/MP4 파일은 아직 캡처하지 않았다.
