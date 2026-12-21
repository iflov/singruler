from __future__ import annotations

from pathlib import Path
from dataclasses import replace
from typing import Mapping

import pytest

from worker_audio.__main__ import ensure_consumer_group, process_message, process_pending
from worker_audio.config import WorkerConfig


REPO_ROOT = Path(__file__).resolve().parents[2]


def make_config(max_retries: int = 3) -> WorkerConfig:
    return WorkerConfig(
        redis_url="redis://localhost:6379/0",
        pg_dsn="postgresql://app:app@localhost:5432/app",
        stream="analysis:jobs",
        group="audio-workers",
        consumer="worker-1",
        bucket="singruler-test",
        project_id=None,
        storage_endpoint=None,
        storage_public_endpoint=None,
        worker_once=True,
        block_ms=1,
        metrics_port=0,
        xautoclaim_min_idle_ms=300_000,
        max_retries=max_retries,
        dlq_stream="analysis:dlq",
        reclaim_count=10,
    )


class FakeGroupRedis:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, str, bool]] = []

    def xgroup_create(self, stream: str, group: str, *, id: str, mkstream: bool) -> bool:
        self.calls.append((stream, group, id, mkstream))
        return True


def test_new_consumer_group_reads_jobs_queued_before_worker_start() -> None:
    redis = FakeGroupRedis()

    ensure_consumer_group(redis, make_config())

    assert redis.calls == [("analysis:jobs", "audio-workers", "0-0", True)]


class FakeRedis:
    def __init__(
        self,
        messages: list[tuple[str, dict[str, str]]] | None = None,
        delivery_count: int = 1,
    ) -> None:
        self.messages = messages or []
        self.delivery_count = delivery_count
        self.acked: list[tuple[str, str, str]] = []
        self.dlq_entries: list[tuple[str, dict[str, str]]] = []

    def xautoclaim(
        self,
        _stream: str,
        _group: str,
        _consumer: str,
        *,
        min_idle_time: int,
        start_id: str,
        count: int,
    ) -> tuple[str, list[tuple[str, dict[str, str]]]]:
        assert min_idle_time == 300_000
        assert start_id == "0-0"
        assert count == 10
        return "0-0", self.messages

    def xpending_range(
        self,
        _stream: str,
        _group: str,
        *,
        min: str,
        max: str,
        count: int,
    ) -> list[dict[str, int | str]]:
        assert min == max
        assert count == 1
        return [{"message_id": min, "times_delivered": self.delivery_count}]

    def xadd(self, stream: str, fields: Mapping[str, str]) -> str:
        self.dlq_entries.append((stream, dict(fields)))
        return "1782379900000-0"

    def xack(self, stream: str, group: str, message_id: str) -> int:
        self.acked.append((stream, group, message_id))
        return 1


def test_process_pending_reprocesses_reclaimed_messages(monkeypatch: pytest.MonkeyPatch) -> None:
    redis = FakeRedis(
        messages=[("1782379900000-0", {"sessionId": "session-1", "objectKey": "audio.wav"})],
        delivery_count=2,
    )
    processed: list[tuple[str, Mapping[str, str]]] = []

    def fake_process_message(
        _redis: FakeRedis,
        _config: WorkerConfig,
        message_id: str,
        fields: Mapping[str, str],
    ) -> None:
        processed.append((message_id, fields))

    monkeypatch.setattr("worker_audio.__main__.process_message", fake_process_message)

    assert process_pending(redis, make_config()) == 1
    assert processed == [
        ("1782379900000-0", {"sessionId": "session-1", "objectKey": "audio.wav"})
    ]
    assert redis.dlq_entries == []
    assert redis.acked == []


def test_process_pending_moves_exhausted_messages_to_dlq(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    redis = FakeRedis(
        messages=[("1782379900000-1", {"sessionId": "session-2", "objectKey": "broken.wav"})],
        delivery_count=4,
    )
    processed: list[str] = []
    failed_sessions: list[str] = []
    monkeypatch.setattr(
        "worker_audio.__main__.mark_failed",
        lambda _config, session_id: failed_sessions.append(session_id),
    )
    monkeypatch.setattr(
        "worker_audio.__main__.process_message",
        lambda *_args: processed.append("called"),
    )

    assert process_pending(redis, make_config(max_retries=3)) == 1
    assert processed == []
    assert failed_sessions == ["session-2"]
    assert redis.acked == [("analysis:jobs", "audio-workers", "1782379900000-1")]
    assert redis.dlq_entries == [
        (
            "analysis:dlq",
            {
                "deliveryCount": "4",
                "failedReason": "max_retries_exceeded",
                "objectKey": "broken.wav",
                "originalMessageId": "1782379900000-1",
                "sessionId": "session-2",
            },
        )
    ]


def test_process_pending_ignores_empty_reclaim_result(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    redis = FakeRedis(messages=[])
    monkeypatch.setattr(
        "worker_audio.__main__.process_message",
        lambda *_args: pytest.fail("no message should be processed"),
    )

    assert process_pending(redis, make_config()) == 0
    assert redis.dlq_entries == []
    assert redis.acked == []


def test_process_message_acks_completed_outbox_duplicate_without_reanalysis(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    redis = FakeRedis()
    monkeypatch.setattr("worker_audio.__main__.is_analysis_job_completed", lambda *_args: True)
    monkeypatch.setattr(
        "worker_audio.__main__.mark_processing",
        lambda *_args: pytest.fail("completed event must not be analyzed again"),
    )

    process_message(
        redis,
        make_config(),
        "1782379900000-2",
        {"objectKey": "audio.wav", "outboxId": "outbox-1", "sessionId": "session-1"},
    )

    assert redis.acked == [("analysis:jobs", "audio-workers", "1782379900000-2")]


def test_transient_failure_stays_retryable_instead_of_marking_session_failed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    redis = FakeRedis()
    config = replace(make_config(), worker_once=False)
    monkeypatch.setattr("worker_audio.__main__.is_analysis_job_completed", lambda *_args: False)
    monkeypatch.setattr("worker_audio.__main__.mark_processing", lambda *_args: None)
    monkeypatch.setattr("worker_audio.__main__.analyze", lambda *_args: (_ for _ in ()).throw(IOError("gcs down")))
    monkeypatch.setattr(
        "worker_audio.__main__.mark_failed",
        lambda *_args: pytest.fail("retryable failure must not become terminal"),
    )

    process_message(
        redis,
        config,
        "1782379900000-3",
        {"objectKey": "audio.wav", "outboxId": "outbox-2", "sessionId": "session-2"},
    )

    assert redis.acked == []


def test_main_reclaims_pending_before_blocking_read() -> None:
    source = (REPO_ROOT / "worker-audio/worker_audio/__main__.py").read_text(encoding="utf-8")

    assert source.index("reclaimed_count = process_pending(redis_client, config)") < source.index(
        "messages = redis_client.xreadgroup("
    )
