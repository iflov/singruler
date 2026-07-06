# Week3 RAG Threshold Evaluation

Date: 2026-07-06

This slice keeps `SIMILARITY_THRESHOLD=0.30` as the first production value from
`docs/plans/week3-rag-feedback-slice.md`. The repo does not include the user's
private Obsidian vocal KB, so this rollout uses deterministic fixtures rather
than a live corpus evaluation.

| Fixture                                  | Expected related chunk rank | Max cosine | Threshold | Result            |
| ---------------------------------------- | --------------------------: | ---------: | --------: | ----------------- |
| `unstable_pitch` -> pitch stability note |                           1 |       0.91 |      0.30 | pass, generate    |
| `narrow_range` -> breath support note    |                           1 |       0.88 |      0.30 | pass, generate    |
| unrelated weakness query                 |                        none |       0.29 |      0.30 | fail, no evidence |

Measured behavior is locked in `worker-rag/tests/test_pipeline.py`:

- max cosine below `0.30` stores `status='no_evidence'` and does not call generation
- max cosine at or above the gate proceeds to generation
- generated citations still must intersect retrieved `chunk_id` values before grounded feedback is stored

Follow-up when the real KB directory is available: build a private query -> expected
chunk fixture from the Obsidian notes and re-run Recall@4 before changing the threshold.
