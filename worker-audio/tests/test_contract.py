from __future__ import annotations

from dataclasses import fields
from pathlib import Path

import pytest

from worker_audio.config import ANALYZER_VERSION
from worker_audio.db import mark_failed, mark_processing, save_metrics_and_flags
from worker_audio.processor import AudioMetrics, PITCH_METRIC_DB_COLUMNS
from worker_audio.rules import WeaknessFlag


REPO_ROOT = Path(__file__).resolve().parents[2]
PITCH_DB_TO_RESPONSE = {
    "pitch_stability_cents": "pitchStabilityCents",
    "f0_min_hz": "f0MinHz",
    "f0_max_hz": "f0MaxHz",
    "longest_sustain_s": "longestSustainS",
    "voiced_frame_count": "voicedFrameCount",
    "analyzer_version": "analyzerVersion",
    "dynamic_range_st": "dynamicRangeSt",
}
WEAKNESS_FLAG_COLUMNS = {
    "id",
    "session_id",
    "tag",
    "severity",
    "evidence",
    "created_at",
}
WEAKNESS_EVIDENCE_KEYS = {
    "metric",
    "observed",
    "threshold",
    "comparator",
    "analyzer_version",
}


def read_repo_file(path: str) -> str:
    return (REPO_ROOT / path).read_text(encoding="utf-8")


def test_metric_contract_fields_are_bound_across_worker_entity_and_response() -> None:
    dataclass_fields = {field.name for field in fields(AudioMetrics)}
    db_source = read_repo_file("worker-audio/worker_audio/db.py")
    entity_source = read_repo_file("src/sessions/entities/session-metric.entity.ts")
    service_source = read_repo_file("src/sessions/sessions.service.ts")

    for db_column in PITCH_METRIC_DB_COLUMNS:
        worker_field = db_column
        assert worker_field in dataclass_fields
        assert db_column in db_source
        assert f"name: '{db_column}'" in entity_source
        assert PITCH_DB_TO_RESPONSE[db_column] in service_source

    assert "dynamic_range_st" not in db_source
    assert "name: 'dynamic_range_st'" in entity_source
    assert "dynamicRangeSt" in service_source


def test_weakness_flag_contract_fields_are_bound_across_worker_db_entity_and_response() -> None:
    dataclass_fields = {field.name for field in fields(WeaknessFlag)}
    db_source = read_repo_file("worker-audio/worker_audio/db.py")
    migration_source = read_repo_file("src/database/migrations/1782374400000-AddWeaknessFlags.ts")
    entity_source = read_repo_file("src/sessions/entities/weakness-flag.entity.ts")
    service_source = read_repo_file("src/sessions/sessions.service.ts")

    assert dataclass_fields == {"tag", "severity", "evidence"}
    for column in WEAKNESS_FLAG_COLUMNS:
        assert column in migration_source

    for column in {"session_id", "tag", "severity", "evidence"}:
        assert column in db_source

    assert "name: 'session_id'" in entity_source
    assert "name: 'tag'" in entity_source
    assert "name: 'severity'" in entity_source
    assert "name: 'evidence'" in entity_source
    assert "WeaknessFlagResponse" in service_source
    assert "weaknessFlags" in service_source
    assert "THRESHOLD_" not in service_source
    assert "unstable_pitch" not in service_source


def test_weakness_flag_evidence_contract_keys_are_present() -> None:
    flag = WeaknessFlag(
        tag="unstable_pitch",
        severity="warning",
        evidence={
            "metric": "pitch_stability_cents",
            "observed": 60.0,
            "threshold": 50.0,
            "comparator": ">",
            "analyzer_version": ANALYZER_VERSION,
        },
    )

    assert set(flag.evidence) >= WEAKNESS_EVIDENCE_KEYS


def test_save_metrics_and_flags_upsert_overwrites_new_pitch_columns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    recorder = RecordingConnection()
    monkeypatch.setattr("worker_audio.db.psycopg.connect", lambda _dsn: recorder)
    metrics = AudioMetrics(
        duration_s=3.0,
        voiced_ratio=0.95,
        pitch_stability_cents=1.25,
        f0_min_hz=220.0,
        f0_max_hz=440.0,
        longest_sustain_s=2.5,
        voiced_frame_count=180,
        analyzer_version=ANALYZER_VERSION,
    )
    config = type("Config", (), {"pg_dsn": "postgresql://example"})()
    flags = [
        WeaknessFlag(
            tag="unstable_pitch",
            severity="warning",
            evidence={
                "metric": "pitch_stability_cents",
                "observed": 60.0,
                "threshold": 50.0,
                "comparator": ">",
                "analyzer_version": ANALYZER_VERSION,
            },
        ),
    ]

    save_metrics_and_flags(config, "session-id", metrics, flags, outbox_id="outbox-id")

    upsert_sql, params = recorder.statements[0]
    assert "INSERT INTO session_metrics" in upsert_sql
    assert "dynamic_range_st" not in upsert_sql
    for db_column in PITCH_METRIC_DB_COLUMNS:
        assert db_column in upsert_sql
        assert f"{db_column} = EXCLUDED.{db_column}" in upsert_sql

    assert params == (
        "session-id",
        3.0,
        0.95,
        1.25,
        220.0,
        440.0,
        2.5,
        180,
        ANALYZER_VERSION,
    )
    delete_sql, delete_params = recorder.statements[1]
    assert "DELETE FROM weakness_flags WHERE session_id = %s" in delete_sql
    assert delete_params == ("session-id",)

    flag_insert_sql, flag_params = recorder.statements[2]
    assert "INSERT INTO weakness_flags" in flag_insert_sql
    assert "ON CONFLICT (session_id, tag)" in flag_insert_sql
    assert flag_params is not None
    assert flag_params[:3] == ("session-id", "unstable_pitch", "warning")

    status_sql, status_params = recorder.statements[3]
    assert "status = 'analyzed'" in status_sql
    assert "failure_reason = NULL" in status_sql
    assert status_params == ("session-id",)

    receipt_sql, receipt_params = recorder.statements[4]
    assert "INSERT INTO analysis_job_receipts" in receipt_sql
    assert receipt_params == ("outbox-id",)


def test_save_metrics_and_flags_deletes_orphan_flags_when_none_remain(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    recorder = RecordingConnection()
    monkeypatch.setattr("worker_audio.db.psycopg.connect", lambda _dsn: recorder)
    metrics = AudioMetrics(
        duration_s=3.0,
        voiced_ratio=0.95,
        pitch_stability_cents=1.25,
        f0_min_hz=220.0,
        f0_max_hz=440.0,
        longest_sustain_s=2.5,
        voiced_frame_count=180,
        analyzer_version=ANALYZER_VERSION,
    )
    config = type("Config", (), {"pg_dsn": "postgresql://example"})()

    save_metrics_and_flags(config, "session-id", metrics, [])

    assert "DELETE FROM weakness_flags WHERE session_id = %s" in recorder.statements[1][0]
    assert all("INSERT INTO weakness_flags" not in statement for statement, _ in recorder.statements)


class RecordingConnection:
    def __init__(self) -> None:
        self.statements: list[tuple[str, tuple[object, ...] | None]] = []

    def __enter__(self) -> "RecordingConnection":
        return self

    def __exit__(self, *_args: object) -> None:
        return None

    def transaction(self) -> "RecordingConnection":
        return self

    def execute(self, sql: str, params: tuple[object, ...] | None = None) -> None:
        self.statements.append((sql, params))


def test_mark_failed_never_overwrites_an_already_analyzed_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    recorder = RecordingConnection()
    monkeypatch.setattr("worker_audio.db.psycopg.connect", lambda _dsn: recorder)
    config = type("Config", (), {"pg_dsn": "postgresql://example"})()

    mark_failed(config, "session-1", "processing_failed")

    sql, params = recorder.statements[0]
    normalized = " ".join(sql.split())
    # A duplicate outbox delivery that exhausts its retries must not roll a
    # session that already produced metrics back to 'failed'.
    assert "status <> 'analyzed'" in normalized
    assert "failure_reason = %s" in normalized
    assert params == ("processing_failed", "session-1")


def test_mark_processing_never_overwrites_an_already_analyzed_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    recorder = RecordingConnection()
    monkeypatch.setattr("worker_audio.db.psycopg.connect", lambda _dsn: recorder)
    config = type("Config", (), {"pg_dsn": "postgresql://example"})()

    mark_processing(config, "session-1")

    sql, params = recorder.statements[0]
    assert "status <> 'analyzed'" in sql
    assert params == ("session-1",)
