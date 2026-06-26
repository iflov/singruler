from __future__ import annotations

import psycopg

from .config import WorkerConfig
from .processor import AudioMetrics


def mark_processing(config: WorkerConfig, session_id: str) -> None:
    with psycopg.connect(config.pg_dsn) as conn:
        conn.execute(
            "UPDATE sessions SET status = 'processing', updated_at = now() WHERE id = %s",
            (session_id,),
        )


def save_metrics(config: WorkerConfig, session_id: str, metrics: AudioMetrics) -> None:
    with psycopg.connect(config.pg_dsn) as conn:
        with conn.transaction():
            conn.execute(
                """
                INSERT INTO session_metrics (session_id, duration_s, voiced_ratio)
                VALUES (%s, %s, %s)
                ON CONFLICT (session_id)
                DO UPDATE SET
                  duration_s = EXCLUDED.duration_s,
                  voiced_ratio = EXCLUDED.voiced_ratio
                """,
                (session_id, metrics.duration_s, metrics.voiced_ratio),
            )
            conn.execute(
                "UPDATE sessions SET status = 'analyzed', updated_at = now() WHERE id = %s",
                (session_id,),
            )


def mark_failed(config: WorkerConfig, session_id: str) -> None:
    with psycopg.connect(config.pg_dsn) as conn:
        conn.execute(
            "UPDATE sessions SET status = 'failed', updated_at = now() WHERE id = %s",
            (session_id,),
        )
