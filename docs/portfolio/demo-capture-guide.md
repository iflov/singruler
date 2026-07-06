# Demo Capture Guide

Goal: capture one continuous story, not separate feature clips.

> Login -> upload -> metrics -> weakness flags -> KB-cited RAG feedback -> trend view.

## Current Capture Status

- Public GKE URL: pending.
- Root README URL field: placeholder until deployment is confirmed.
- GKE worker-rag Deployment manifest: pending.
- Web UI currently covers login, sessions, and trends. Upload and feedback-card capture needs either the final UI or a temporary controlled demo screen before `assets/demo.gif` can be considered complete.
- `mmdc`, `ffmpeg`, and `gitleaks` were not available in this local environment during the documentation pass, so media generation and binary secret scanning remain manual follow-ups.

## Pre-Capture Checklist

- [ ] Use a separate test account, not a personal email or production identity.
- [ ] Use a fresh browser profile with no personal bookmarks, extensions, or saved credentials visible.
- [ ] Close DevTools and all network/header views.
- [ ] Confirm JWTs, cookies, API keys, DB URLs, GCS bucket internals, and terminal prompts are not visible.
- [ ] Demo audio is self-recorded by the owner of the service. Do not use external songs or copyrighted backing tracks.
- [ ] Use a short file name that reveals no personal data, for example `demo-self-recording.wav`.
- [ ] Run the upload, analysis, and feedback flow once before recording so slow first-time setup does not appear in the GIF.

## Scenario

Target length: 45 seconds or less.

1. Login screen, 3 to 5 seconds.
2. Upload a self-recorded audio file and confirm the session is created, 5 to 10 seconds.
3. Show analyzed metrics: `pitch_stability_cents`, `f0_min_hz`, `f0_max_hz`, `longest_sustain_s`, 5 to 10 seconds.
4. Show `weakness_flags` and the RAG feedback card with at least one KB citation, 10 to 15 seconds.
5. Show the trend chart across sessions, 5 to 10 seconds.

The narration should stay on one sentence: "A recording becomes objective metrics, the metrics become weakness flags, and the flags retrieve cited KB guidance."

## Local Smoke Setup

Core API/audio stack:

```bash
cp .env.example .env
docker compose up -d --build
curl http://localhost:3000/v1/system/health
```

Static web preview:

```bash
cd apps/web
corepack yarn install
NEXT_PUBLIC_API_BASE_URL=http://localhost:3000 corepack yarn dev
```

RAG worker one-shot with fake providers:

```bash
python3 -m venv .venv-worker-rag
. .venv-worker-rag/bin/activate
pip install -r worker-rag/requirements.txt
PYTHONPATH=worker-rag WORKER_RAG_FAKE_PROVIDERS=1 WORKER_ONCE=true python -m worker_rag
```

## Convert MP4 To GIF

Record a browser MP4 first, then convert with ffmpeg:

```bash
ffmpeg -i demo.mp4 -vf "fps=12,scale=1280:-1:flags=lanczos,palettegen" /tmp/singruler-palette.png
ffmpeg -i demo.mp4 -i /tmp/singruler-palette.png -filter_complex "fps=12,scale=1280:-1:flags=lanczos[x];[x][1:v]paletteuse" docs/portfolio/assets/demo.gif
ls -lh docs/portfolio/assets/demo.gif
```

If the GIF is larger than 10 MB, use a shorter cut, lower scale, or publish an MP4 link and keep only screenshots in the repository.

## Post-Capture Secret Scan

Preferred:

```bash
gitleaks detect --source docs/portfolio/assets/
```

Manual fallback:

```bash
strings docs/portfolio/assets/demo.gif | rg "eyJ|postgres://|postgresql://|BEGIN PRIVATE|AIza|@|singruler-[a-z0-9-]+"
strings docs/portfolio/assets/screenshot-dashboard.png | rg "eyJ|postgres://|postgresql://|BEGIN PRIVATE|AIza|@|singruler-[a-z0-9-]+"
strings docs/portfolio/assets/screenshot-feedback.png | rg "eyJ|postgres://|postgresql://|BEGIN PRIVATE|AIza|@|singruler-[a-z0-9-]+"
```

Treat any match as a blocker until reviewed.

## Teardown

- [ ] Stop local capture services: `docker compose down` unless the stack is still needed.
- [ ] For GKE capture, confirm no demo-only jobs are pending in `analysis:jobs` or `feedback:jobs`.
- [ ] Scale or remove demo-only worker capacity after capture.
- [ ] Keep only sanitized media under `docs/portfolio/assets/`.
- [ ] Replace root README placeholders only after the public URL and media are verified.
