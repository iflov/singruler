# SingRuler Portfolio Artifacts

This folder keeps the Week4 portfolio slice artifacts close to the ADR and architecture sources they quote.

| Artifact                                             | Purpose                                                                                    | Status                                  |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------- |
| [architecture-diagram.mmd](architecture-diagram.mmd) | Mermaid source extracted from `docs/ARCHITECTURE.md` with ADR comments on nodes and edges. | Ready                                   |
| `architecture-diagram.png`                           | Optional rendered image for README/portfolio embeds.                                       | Pending `mmdc` or VS Code render        |
| [demo-capture-guide.md](demo-capture-guide.md)       | Secret-safe demo capture checklist, scenario, conversion, and teardown steps.              | Ready                                   |
| [portfolio-narrative.md](portfolio-narrative.md)     | 생각등대 template narrative: architecture, problem, solution, tradeoffs, result.           | Ready                                   |
| `assets/demo.gif`                                    | Final 45-second one-flow demo.                                                             | Pending deployed/local capture          |
| `assets/screenshot-dashboard.png`                    | Trend chart screenshot.                                                                    | Pending capture                         |
| `assets/screenshot-feedback.png`                     | Grounded feedback card screenshot.                                                         | Pending upload/feedback-card UI capture |

## Render Diagram

When Mermaid CLI is available:

```bash
mmdc -i docs/portfolio/architecture-diagram.mmd -o docs/portfolio/architecture-diagram.png -b transparent
```

If `mmdc` is unavailable, keep the `.mmd` source as the reviewable artifact. GitHub can render the equivalent Mermaid block in the root README.

## Source Of Truth Contract

Architecture decisions are not redefined in this folder. Update order:

1. [docs/adr/README.md](../adr/README.md) and the matching ADR.
2. [docs/ARCHITECTURE.md](../ARCHITECTURE.md).
3. [architecture-diagram.mmd](architecture-diagram.mmd).
4. [../../README.md](../../README.md).

The narrative links to these sources instead of inventing independent stack, cost, or component claims.
