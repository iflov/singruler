# SingRuler Portfolio Narrative

## 1. Architecture

SingRuler is a GKE-based vocal analysis service: a static Next.js SPA calls a NestJS API, uploads audio directly to GCS through signed URLs, and reads back session metrics plus feedback. The API owns authentication, user isolation, upload/session APIs, and feedback endpoints. Redis Streams separate Node API work submission from Python workers. `worker-audio` extracts pYIN metrics and weakness flags, while `worker-rag` uses those flags to search the KB and write grounded feedback with citations.

Source: [docs/ARCHITECTURE.md](../ARCHITECTURE.md) and [architecture-diagram.mmd](architecture-diagram.mmd).

## 2. Problem

Coin karaoke recordings are hard to evaluate safely because the service does not own a reference melody or copyrighted source track. The product therefore avoids original-song scoring and instead tracks a user's own trend: pitch stability, range, sustain, voiced ratio, and weakness flags across sessions. As a public multiuser service, it also has to isolate user data, avoid leaking recordings through the API server, and stay inside a personal operating budget.

RAG adds a second trust problem. Feedback is useful only when it is grounded in vocal technique or journal KB evidence. The design therefore treats weak retrieval as a reason to skip generation or store `no_evidence`, not as a reason to let the model improvise.

## 3. Solution

The core story is one pipeline: upload -> metrics -> weakness -> cited feedback.

Upload uses GCS signed URLs so the API does not proxy large audio files. After upload confirmation, the API stores a session and enqueues `analysis:jobs` in Redis Streams. This keeps the Node API and Python audio worker loosely coupled while preserving an inspectable queue boundary.

`worker-audio` downloads the object and extracts pYIN-based metrics behind a pitch extractor port. It stores `session_metrics` and `weakness_flags` in Postgres. The weakness flags are the bridge from "what happened in the recording" to "what should the user practice next."

`worker-rag` reads feedback jobs, builds a query from weakness flags, embeds it with OpenAI `text-embedding-3-large`, and combines pgvector similarity with `pg_trgm` lexical retrieval. Gemini via Vertex AI generates strict JSON feedback, and the worker only stores citations that intersect retrieved chunk ids. Empty evidence or invalid citations become `no_evidence`.

## 4. Tradeoffs

**Cost defense.** GKE Standard was chosen for real Kubernetes operating experience, but the design keeps the cluster lean: frontend files go to GCS instead of a FE pod, Postgres/Redis are self-hosted for learning and budget control, and bursty worker work can move to Spot nodes. ADR-001, ADR-005, ADR-008, and ADR-011 carry this axis.

**Operations signal.** The project intentionally takes on operational surfaces that are visible in a backend portfolio: GKE node pools, Terraform, Kubernetes manifests, Redis Streams, self-host observability, and auth internals. Firebase, Autopilot, or managed logging would reduce burden, but would also remove parts of the operating story the project is meant to prove. ADR-001, ADR-007, ADR-009, and ADR-010 carry this axis.

**Measure before replacing.** pYIN, OpenAI embeddings, and self-host Postgres are not forever choices. They sit behind ports or migration paths with explicit replacement triggers: CREPE if pitch extraction consistency fails, BGE-M3/Solar if retrieval recall is poor, and Cloud SQL if self-host stateful operation becomes too expensive. ADR-004, ADR-005, and ADR-008 carry this axis.

**Right-sized omissions.** RabbitMQ, Elasticsearch, SSR, and tracing are consciously omitted. Redis Streams covers one job family across Node and Python, pgvector plus `pg_trgm` covers the KB scale, static export avoids frontend cluster memory, and tracing waits until the MVP has enough distributed complexity to justify it. ADR-003, ADR-008, ADR-009, and ADR-011 carry this axis.

## 5. Result

Verified in the current checkout: auth/upload/session APIs, pYIN audio metrics, weakness flags, RAG feedback backend contracts, worker-rag fake-provider path, Terraform plus k8s manifests for API/worker-audio/backup/observability, ArgoCD app stubs, and the static web preview for login, sessions, and trends.

Still pending before a final public portfolio demo: a real public GKE URL, worker-rag deployment manifest, sanitized `docs/portfolio/assets/demo.gif`, screenshots, and a web demo surface that shows upload plus grounded feedback card in one browser flow. Until those are captured, the root README keeps demo media as a documented follow-up rather than presenting fake or stale assets.

The interview story should stay bounded to what is verified: "I built the backend and worker pipeline for recording upload, pYIN metrics, weakness flags, and cited RAG feedback; the current web app demonstrates login, session, and trend views, with final upload/feedback demo capture pending deployment UI."
