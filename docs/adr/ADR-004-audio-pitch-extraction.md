# ADR-004 — 오디오 분석 런타임 / 피치 추출 (Audio Analysis Runtime & Pitch Extraction)

- **상태**: Accepted
- **결정일**: 2026-06-25
- **현재 실행 환경**: 2026-12-29부터 공개 환경 없이 로컬 Docker Compose로 실행한다. 이 문서의 GKE·Spot 워커 전제는 배포할 때의 설계이며 pYIN 선택은 그대로다. [ADR-001 개정](ADR-001-deployment-orchestration.md) 참고
- **관련 결정**: ADR-001(Spot worker 풀 — 기동 속도와 직결), ADR-003(Redis Streams로 잡 수신)

## 컨텍스트

오디오 분석은 별도 **Python 워커**가 담당한다(오디오/DSP 생태계가 Python-native). 핵심 선택은 **피치(f0) 추출 라이브러리**.
제품의 목표는 **원곡 대비 채점이 아니라 "내 시계열 추세" 분석** — 따라서 절대 정확도보다 **측정 일관성**이 더 중요하다.

> **중요(제약 변경)**: 초기 STACK_RATIONALE는 "무료 e2-micro 1GB RAM에 torch가 안 들어감"을 이유로 pYIN을 골랐다. 그러나 ADR-001에서 배포가 **GKE Standard + e2-standard-2(8GB) + Spot worker 풀**로 바뀌어 **1GB 제약은 사라졌다.** 따라서 이 결정은 옛 제약이 아니라 **실제 장단점으로 재판단**한다.

## 결정

**피치 추출 = librosa pYIN 우선. 피치 추출을 인터페이스로 추상화해 CREPE로 교체 가능하게 둔다.**

pYIN을 고른 이유(재판단된 근거):

- **가벼움 → 빠른 콜드 스타트**: torch 불필요, 이미지가 작다. **Spot 워커는 선점(preemption)으로 자주 재기동**되므로 기동 속도가 실질 이점.
- **추세 분석엔 충분**: 코인노래방 보컬은 거의 단성(monophonic)이고, 우리는 절대 정확도가 아니라 추세를 보므로 일관된 측정이면 족하다.

## 교체 트리거 (CREPE로 넘어가는 기준 — 감이 아니라 측정)

아래 중 하나라도 무너지면 CREPE(torchcrepe)로 교체:

1. **재현성**: 같은 녹음을 여러 번 분석했을 때 지표(특히 pitch_stability_cents, f0_min/max)가 **허용 오차 내에서 일관**되지 않음.
2. **합성 신호 정확도**: 주파수를 아는 **사인파·글리산도** 입력에 대해 pYIN이 그 값을 기대 오차 내로 맞히지 못함.
3. (보조) 실제 녹음에서 명백한 옥타브 오류·voiced 구간 오검출이 반복.

→ 1·2는 단위 테스트로 자동 측정(합성 신호 고정 입력 → 기대 출력). 교체 판단을 객관화한다.

## 대안 (검토 후 — 현재 비채택, 교체 후보)

- **CREPE / torchcrepe**: 딥러닝 기반으로 **정확도가 더 높음**(저·고음 경계, 불안정 발성에 강함). 단 torch 의존성으로 **이미지가 무겁고(수백 MB~GB) 콜드 스타트 느림**, GPU 없이 CPU면 분석 느림(배치라 치명적이진 않음). → Spot 잦은 재기동과 상충. 교체 트리거 충족 시 채택.

## 트레이드오프 (감수하는 것)

- pYIN은 잡음·다성에서 CREPE보다 정확도가 낮다. → 단성·추세 분석 맥락에서 수용. 무너지면 교체 트리거로 전환.
- 추상화 레이어의 간접 비용. → 교체 유연성과 "측정 후 결정" 원칙을 위해 수용.

## 한 줄 요약 (면접용)

> "초기엔 1GB 메모리 제약 때문에 pYIN을 골랐지만, 배포가 GKE(8GB Spot 워커)로 바뀌며 그 제약이 사라졌다. 그래서 실제 장단점으로 재판단했고 — Spot 워커의 잦은 재기동엔 가벼운 pYIN의 빠른 기동이 유리하고, 추세 분석엔 정확도보다 측정 일관성이 중요해 pYIN을 유지했다. 다만 피치 추출을 인터페이스로 감싸고, 재현성·합성 신호 정확도라는 명시적 교체 트리거를 정해 무너지면 CREPE로 전환하게 설계했다."

## 휴대폰 녹음 디코딩 (2026-12-21, SR-3/SR-6)

웹과 API가 받는 M4A(AAC), ADTS AAC, WebM(Opus)은 libsndfile이 열지 못해 분석이
`Format not recognised`로 실패했다. 디코딩 책임을 워커에 유지하고 libsndfile이 열 수 있는
형식의 기존 샘플, 분석 경로와 지표를 유지한다.

PyAV wheel을 조사한 결과 GPL v2 코덱인 libx264와 libx265를 포함했다. PyAV와 FFmpeg를
모두 직접 빌드하는 비용을 피하고, FFmpeg 실행 파일만 LGPL 구성으로 직접 빌드해
subprocess로 호출한다. 조사 원문은 `~/worklog/evidence/SingRuler/SRT-2/license-check-r1/`에 있다.

### 빌드와 라이선스

- 버전은 FFmpeg 9.1, 공식 소스는 `https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz`다.
  SHA-256은 `1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433`이다.
  공식 릴리스 키 지문 `FCF986EA15E6E293A5644F10B4322F04D67658D8`로 서명을 확인했다.
  Dockerfile은 다운로드한 소스 해시가 일치해야 압축을 풀고 빌드를 시작한다.
- `--disable-autodetect --disable-everything --disable-network --disable-gpl --disable-nonfree`로
  구성하고 `mov,aac,matroska` demuxer와 내장 `aac,opus` decoder/parser, `fd,pipe` protocol,
  `pcm_f32le` encoder와 muxer(실행 시 `-f f32le`), `aresample,aformat,anull` filter를 활성화한다.
  의존 필터는 FFmpeg configure가 결정한다. 정확한 전체 옵션은 `worker-audio/Dockerfile`과
  빌드한 이미지의 `ffmpeg -version`을 확인한다. 외부 코덱 라이브러리는 설치·활성화하지 않는다.
- FFmpeg 공식 [라이선스 안내](https://ffmpeg.org/legal.html)는 기본 LGPL 2.1 이상 및
  선택적 GPL 구성요소를 설명한다. 워커는 독립 실행 파일을 호출하며 FFmpeg 라이브러리를
  Python 프로세스에 링크하지 않는다. 컴파일러와 빌드 소스는 별도 단계에 두고 최종 이미지에
  실행 파일과 LGPL 라이선스 사본을 복사한다.
- 이미지를 제3자에게 배포하기 전에는 LGPL 라이선스와 저작권 고지, 배포 바이너리에 정확히
  대응하는 FFmpeg 전체 소스 및 수정 사항, 빌드 명령을 함께 제공하는 방법을 확인한다.
  재배포 및 수정본에 관한 권리를 보존하고 관련 약관, 소스 제공 위치와 기간, 해당 지역의
  코덱 특허 사항도 배포 시점에 검토한다. 공식 [LGPL 2.1](https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html)과
  FFmpeg의 라이선스 체크리스트를 근거로 삼는다.

### 입력과 자원 제한

업로드는 신뢰할 수 없는 입력이다. FFmpeg 입력은 임시 파일의 열린 stdin 파일 디스크립터
(`fd:`)만 허용하고 shell을 사용하지 않는다. `fd:`는 M4A의 seek를 지원하며 URL에
다른 파일 디스크립터 번호를 넣을 수 없다. 파일 경로 및 네트워크 프로토콜은 빌드에서
제외하고 실행 시에도 입력 protocol, format, codec allowlist를 적용한다. MOV 외부 트랙
참조 허용 옵션은 기본값(비활성화)을 사용한다. stdout은 48 kHz mono float32 PCM이다.

기본 최대 길이 600초이면 `600 × 48,000 × 4 = 115,200,000`바이트까지만 읽는다.
메타데이터가 실제보다 짧더라도 PCM 상한을 한 바이트 넘는 즉시 프로세스를 종료한다.
30초의 단일 monotonic deadline은 stdout 읽기와 프로세스 종료 모두에 적용하고 어떤
실패에서도 자식 프로세스를 회수하며 임시 파일을 닫는다. 지원되는 소리는 기존 pYIN
추출기로 전달하며 `analyzer_version`은 유지한다.

### ADTS AAC 길이의 한계 (2026-12-21, SR-12)

ADTS에는 인코더의 앞 패딩(priming)과 마지막 AAC 블록을 채우는 끝 샘플 수를 기록할
필드가 없다. AAC-LC는 raw data block당 1024샘플을 디코딩하므로 길이는 파일의 raw data
block 수를 기준으로 산출한다. Apple의 AAC-LC 인코더에서 앞 패딩 2112샘플과 끝 채움
최대 1023샘플이 더해지면 원본보다 `(2112 + 1023) / 샘플률`초 길 수 있다.
44.1 kHz에서는 약 0.071초, 48 kHz에서는 약 0.065초이며 샘플률이 낮을수록 비례해 커진다.
다른 인코더는 앞 패딩이 다를 수 있다. [Apple의 AAC 인코딩 배경 문서](https://developer.apple.com/documentation/quicktime-file-format/background_aac_encoding)와
Main CT 실측 `~/worklog/evidence/SingRuler/SRT-2/mainct-rerun-2bc51b0/`를 근거로 한다.

길이 상한은 실제 디코딩된 PCM 샘플 수에 계속 적용한다. 따라서 원본 녹음 길이가 상한과
거의 일치하는 ADTS는 앞 패딩과 끝 채움 때문에 거절될 수 있다. 인코더별로 이미 확인한
raw data block 수를 합성 fixture의 테스트 기대값으로 두고, M4A와 WebM의 길이 허용 오차는
0.06초를 유지한다.

### 보안 갱신

FFmpeg [보안 공지](https://ffmpeg.org/security.html)와 [릴리스 안내](https://ffmpeg.org/download.html)를
확인해 해당 버전의 파서·demuxer·decoder 수정이 나오면 출시 소스와 서명을 다시 확인하고
Dockerfile의 버전과 SHA-256을 함께 올린다. AMD64 이미지를 새로 빌드하고 `ffmpeg -version`,
`ffmpeg -L`, `ldd` 및 형식/코덱 목록으로 구성과 링크를 확인한다. 합성 WAV 대비 피치·길이,
초과 길이, 손상 입력, 외부 참조 및 timeout 회수 테스트를 다시 통과시킨다. 새 소스와
빌드 명령 및 라이선스 고지는 배포 바이너리와 같은 버전으로 유지한다.

## 음 단위 지표 (2026-12-29, pyin-2)

`pyin-1`은 이웃한 16ms 프레임의 음높이 차이로 흔들림과 지속 시간을 계산했다. 한 프레임 사이의
변화는 작아서 느린 흔들림과 미끄러짐을 구별하지 못했다. 220Hz 합성음을 분석기에 넣은 결과다.

| 입력                     | `pyin-1` 결과 | 문제                                  |
| ------------------------ | ------------- | ------------------------------------- |
| 1Hz, ±100센트 흔들림 5초 | 흔들림 7.9    | 경고 기준 50에 닿지 않는다            |
| 1Hz, ±200센트 흔들림 5초 | 흔들림 14.2   | 경고 기준 50에 닿지 않는다            |
| 한 옥타브 미끄러짐 3초   | 지속 3.0초    | 음을 유지하지 않았는데 긴 음으로 센다 |

`pyin-2`는 음을 먼저 나누고 음마다 잰다. 음높이 추출은 그대로 pYIN이며 CREPE 교체 트리거도 그대로다.

- 음높이 곡선을 0.208초 이동평균으로 펴고, 60센트 이상을 0.24초 안에 옮긴 곳에서 음을 나눈다.
- `pitch_stability_cents`는 0.5초 이상인 음마다 직선 추세를 뺀 표준편차를 구하고 길이로 가중한
  중앙값을 쓴다. 그런 음이 없으면 null이다.
- `longest_sustain_s`는 한 음 안에서 음높이 폭이 220센트를 넘지 않은 가장 긴 시간이다.
- 열 이름, 약점 태그, 임계값(흔들림 50/150센트, 지속 1.0/0.5초)은 바꾸지 않았다.
- `pyin-1`과 `pyin-2`의 두 값은 정의가 달라 비교할 수 없다. 저장된 행은 다시 계산하지 않으므로
  추세를 읽을 때 `analyzer_version`으로 구분한다.

검토한 다른 방법은 지표 이름만 바꾸기(느린 흔들림을 계속 놓친다), 음을 나누지 않고 전체
표준편차를 쓰기(가락이 흔들림으로 잡힌다), 새 열을 더하기(DB와 API가 늘고 옛 지표가 계속 잘못
읽힌다)다.

### 한계

- 0.25초마다 음이 바뀌는 이어 부른 가락은 1Hz의 큰 흔들림과 모양이 같아 흔들림으로 잡힌다.
  곡 전체의 중앙값이라 영향이 줄지만 없어지지는 않는다.
- 2~3Hz 흔들림은 짧은 음 여러 개로 읽혀 `pitch_stability_cents`가 null이 된다.
- 직선으로 처지는 음은 흔들림으로 세지 않는다.
- pYIN이 빠른 흔들림을 깎으므로 이 값으로 비브라토의 폭을 잴 수 없다.
- 임계값은 합성음으로만 확인했고 실제 녹음으로 보정하지 않았다.
