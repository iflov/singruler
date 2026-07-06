# SingRuler 포트폴리오 산출물

이 폴더는 Week4 포트폴리오 슬라이스 산출물을, 이들이 인용하는 ADR·아키텍처 출처 가까이에 둔다.

| 산출물                                               | 목적                                                                       | 상태                            |
| ---------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------- |
| [architecture-diagram.mmd](architecture-diagram.mmd) | `docs/ARCHITECTURE.md`에서 추출한 Mermaid 소스. 노드·엣지에 ADR 주석 포함. | 완료                            |
| `architecture-diagram.png`                           | README/포트폴리오 임베드용 렌더 이미지(선택).                              | `mmdc` 또는 VS Code 렌더 대기   |
| [demo-capture-guide.md](demo-capture-guide.md)       | 시크릿 안전 데모 캡처 체크리스트·시나리오·변환·정리 절차.                  | 완료                            |
| [portfolio-narrative.md](portfolio-narrative.md)     | 생각등대 템플릿 내러티브: 아키텍처·문제·해법·트레이드오프·결과.            | 완료                            |
| `assets/demo.gif`                                    | 최종 45초 단일 흐름 데모.                                                  | 배포/로컬 캡처 대기             |
| `assets/screenshot-dashboard.png`                    | 추세 차트 스크린샷.                                                        | 캡처 대기                       |
| `assets/screenshot-feedback.png`                     | 근거 피드백 카드 스크린샷.                                                 | 업로드/피드백 카드 UI 캡처 대기 |

## 다이어그램 렌더

Mermaid CLI가 있을 때:

```bash
mmdc -i docs/portfolio/architecture-diagram.mmd -o docs/portfolio/architecture-diagram.png -b transparent
```

`mmdc`가 없으면 `.mmd` 소스를 리뷰 가능한 산출물로 유지한다. GitHub는 루트 README의 동일한 Mermaid 블록을 렌더할 수 있다.

## 정본 계약 (Source Of Truth)

아키텍처 결정은 이 폴더에서 다시 정의하지 않는다. 갱신 순서:

1. [docs/adr/README.md](../adr/README.md)와 해당 ADR.
2. [docs/ARCHITECTURE.md](../ARCHITECTURE.md).
3. [architecture-diagram.mmd](architecture-diagram.mmd).
4. [../../README.md](../../README.md).

내러티브는 독립적인 스택·비용·컴포넌트 주장을 지어내지 않고 이 출처들에 링크한다.
