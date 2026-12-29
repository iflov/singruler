from __future__ import annotations

import psycopg
from psycopg.types.json import Jsonb

from .config import WorkerConfig
from .errors import FailureReason
from .processor import AudioMetrics
from .rules import WeaknessFlag


def mark_processing(config: WorkerConfig, session_id: str) -> None:
    with psycopg.connect(config.pg_dsn) as conn:
        conn.execute(
            """
            UPDATE sessions
            SET status = 'processing', updated_at = now()
            WHERE id = %s AND status <> 'analyzed'
            """,
            (session_id,),
        )


def save_metrics_and_flags(
    config: WorkerConfig,
    session_id: str,
    metrics: AudioMetrics,
    flags: list[WeaknessFlag],
    outbox_id: str | None = None,
) -> None:
    with psycopg.connect(config.pg_dsn) as conn:
        with conn.transaction():
            _save_metrics_in_tx(conn, session_id, metrics)
            save_weakness_flags(session_id, flags, conn)
            conn.execute(
                """
                UPDATE sessions
                SET status = 'analyzed', failure_reason = NULL, updated_at = now()
                WHERE id = %s
                """,
                (session_id,),
            )
            if outbox_id is not None:
                conn.execute(
                    """
                    INSERT INTO analysis_job_receipts (outbox_id)
                    VALUES (%s)
                    ON CONFLICT (outbox_id) DO NOTHING
                    """,
                    (outbox_id,),
                )


def is_analysis_job_completed(config: WorkerConfig, outbox_id: str) -> bool:
    with psycopg.connect(config.pg_dsn) as conn:
        row = conn.execute(
            "SELECT 1 FROM analysis_job_receipts WHERE outbox_id = %s",
            (outbox_id,),
        ).fetchone()
    return row is not None


def save_metrics(config: WorkerConfig, session_id: str, metrics: AudioMetrics) -> None:
    save_metrics_and_flags(config, session_id, metrics, [])


def _save_metrics_in_tx(conn: psycopg.Connection, session_id: str, metrics: AudioMetrics) -> None:
    conn.execute(
        """
        INSERT INTO session_metrics (
          session_id,
          duration_s,
          voiced_ratio,
          pitch_stability_cents,
          f0_min_hz,
          f0_max_hz,
          longest_sustain_s,
          voiced_frame_count,
          analyzer_version
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
        ON CONFLICT (session_id)
        DO UPDATE SET
          duration_s = EXCLUDED.duration_s,
          voiced_ratio = EXCLUDED.voiced_ratio,
          pitch_stability_cents = EXCLUDED.pitch_stability_cents,
          f0_min_hz = EXCLUDED.f0_min_hz,
          f0_max_hz = EXCLUDED.f0_max_hz,
          longest_sustain_s = EXCLUDED.longest_sustain_s,
          voiced_frame_count = EXCLUDED.voiced_frame_count,
          analyzer_version = EXCLUDED.analyzer_version
        """,
        (
            session_id,
            metrics.duration_s,
            metrics.voiced_ratio,
            metrics.pitch_stability_cents,
            metrics.f0_min_hz,
            metrics.f0_max_hz,
            metrics.longest_sustain_s,
            metrics.voiced_frame_count,
            metrics.analyzer_version,
        ),
    )


def save_weakness_flags(
    session_id: str,
    flags: list[WeaknessFlag],
    conn: psycopg.Connection,
) -> None:
    conn.execute("DELETE FROM weakness_flags WHERE session_id = %s", (session_id,))

    for flag in flags:
        conn.execute(
            """
            INSERT INTO weakness_flags (
              session_id,
              tag,
              severity,
              evidence
            )
            VALUES (%s, %s, %s, %s)
            ON CONFLICT (session_id, tag)
            DO UPDATE SET
              severity = EXCLUDED.severity,
              evidence = EXCLUDED.evidence,
              created_at = now()
            """,
            (session_id, flag.tag, flag.severity, Jsonb(flag.evidence)),
        )


def mark_failed(config: WorkerConfig, session_id: str, reason: FailureReason) -> None:
    with psycopg.connect(config.pg_dsn) as conn:
        # A duplicate delivery that exhausts its retries must not roll a session
        # that already produced metrics back to 'failed'.
        conn.execute(
            """
            UPDATE sessions
            SET status = 'failed', failure_reason = %s, updated_at = now()
            WHERE id = %s AND status <> 'analyzed'
            """,
            (reason, session_id),
        )
