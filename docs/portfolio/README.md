# SingRuler 포트폴리오 산출물

| 산출물                                                               | 상태                                              | 설명                                                                 |
| -------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------- |
| [architecture-diagram.mmd](architecture-diagram.mmd)                 | 완료                                              | 공개 GKE 수직 흐름과 live 미검증 외부 provider를 구분한 Mermaid 원본 |
| [portfolio-narrative.md](portfolio-narrative.md)                     | 완료                                              | 문제, 해법, 면접 기술 결정, 트레이드오프, 검증·위험                  |
| [RAG 평가·지연·비용](../verification/rag-evaluation-latency-cost.md) | fake provider 배포 검증 완료 / live provider 대기 | gate 회귀, 공개 E2E, fake 지연, 실제 비용 $0와 운영 비용 산식        |
| [demo-capture-guide.md](demo-capture-guide.md)                       | 공개 환경 준비 완료 / 캡처 대기                   | 60~90초 공개 URL 데모 순서와 보안 체크                               |
| `assets/demo.gif` 또는 MP4                                           | 대기                                              | 공개 HTTPS 환경에서 캡처                                             |
| `assets/screenshot-dashboard.png`                                    | 대기                                              | queue/API/audio 관측 화면                                            |
| `assets/screenshot-feedback.png`                                     | 대기                                              | grounded feedback와 citation 화면                                    |

## 정본 순서

1. [ADR](../adr/README.md)
2. [시스템 아키텍처](../ARCHITECTURE.md)
3. [구현·검증 상태](../verification/portfolio-readiness-2026-07-13.md)
4. 이 폴더의 다이어그램·내러티브·데모
5. [루트 README](../../README.md)

공개 웹은 `https://singruler.8-233-110-30.sslip.io`, API는 `https://api.34-128-139-202.sslip.io`에서 검증했다. 현재 공개 RAG는 deterministic fake provider를 사용한다. OpenAI/Vertex live provider 수치는 확인 전까지 실제 결과처럼 쓰지 않고, 배포가 중단되면 README URL과 캡처 상태도 즉시 되돌린다.
