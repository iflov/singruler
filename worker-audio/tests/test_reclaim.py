from __future__ import annotations

from pathlib import Path
from dataclasses import replace
from io import BytesIO
from typing import Mapping
import multiprocessing
import os
import shutil
from uuid import uuid4
import wave

import pytest
from redis import Redis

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
        self.deleted: list[tuple[str, str]] = []
        self.transactions: list[list[tuple[str, ...]]] = []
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

    def pipeline(self, transaction: bool = True) -> FakePipeline:
        assert transaction
        return FakePipeline(self)


class FakePipeline:
    def __init__(self, redis: FakeRedis) -> None:
        self.redis = redis
        self.commands: list[tuple[str, ...]] = []

    def __enter__(self) -> FakePipeline:
        return self

    def __exit__(self, *_args: object) -> None:
        pass

    def xack(self, stream: str, group: str, message_id: str) -> None:
        self.commands.append(("xack", stream, group, message_id))

    def xdel(self, stream: str, message_id: str) -> None:
        self.commands.append(("xdel", stream, message_id))

    def execute(self) -> list[int]:
        self.redis.transactions.append(self.commands)
        for command in self.commands:
            if command[0] == "xack":
                self.redis.acked.append((command[1], command[2], command[3]))
            elif command[0] == "xdel":
                self.redis.deleted.append((command[1], command[2]))
        return [1] * len(self.commands)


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
    assert redis.deleted == []


def test_process_pending_moves_exhausted_messages_to_dlq(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    redis = FakeRedis(
        messages=[("1782379900000-1", {"sessionId": "session-2", "objectKey": "broken.wav"})],
        delivery_count=4,
    )
    processed: list[str] = []
    failed_sessions: list[tuple[str, str]] = []
    monkeypatch.setattr(
        "worker_audio.__main__.mark_failed",
        lambda _config, session_id, reason: failed_sessions.append((session_id, reason)),
    )
    monkeypatch.setattr(
        "worker_audio.__main__.process_message",
        lambda *_args: processed.append("called"),
    )

    assert process_pending(redis, make_config(max_retries=3)) == 1
    assert processed == []
    assert failed_sessions == [("session-2", "processing_failed")]
    assert redis.acked == [("analysis:jobs", "audio-workers", "1782379900000-1")]
    assert redis.deleted == [("analysis:jobs", "1782379900000-1")]
    assert redis.transactions == [[
        ("xack", "analysis:jobs", "audio-workers", "1782379900000-1"),
        ("xdel", "analysis:jobs", "1782379900000-1"),
    ]]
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
    assert redis.deleted == []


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
    assert redis.transactions == [[
        ("xack", "analysis:jobs", "audio-workers", "1782379900000-2"),
        ("xdel", "analysis:jobs", "1782379900000-2"),
    ]]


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
    assert redis.deleted == []


def oversized_wav() -> bytes:
    buffer = BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(8000)
        wav.writeframes(b"\x00\x00" * 16000)
    return buffer.getvalue()


@pytest.mark.parametrize(
    "audio,reason",
    [
        (oversized_wav(), "audio_too_long"),
        (b"", "audio_unreadable"),
        pytest.param(
            b"corrupt audio", "audio_unreadable",
            marks=pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="FFmpeg not installed"),
        ),
        pytest.param(
            (Path(__file__).parent / "fixtures" / "no-audio.mp4").read_bytes(), "audio_unreadable",
            marks=pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="FFmpeg not installed"),
        ),
    ],
    ids=["too-long", "empty", "corrupt", "no-audio-track"],
)
def test_permanent_input_error_finishes_on_first_delivery(monkeypatch, audio, reason):
    redis = FakeRedis()
    config = replace(make_config(), max_audio_duration_s=1)
    failures = []
    monkeypatch.setattr("worker_audio.__main__.mark_processing", lambda *_: None)
    monkeypatch.setattr("worker_audio.processor.download_object", lambda *_: audio)
    monkeypatch.setattr("worker_audio.__main__.mark_failed", lambda _, *args: failures.append(args))

    process_message(redis, config, "1-0", {"sessionId": "session-1", "objectKey": "audio"})

    assert failures == [("session-1", reason)]
    assert redis.dlq_entries == []
    assert redis.transactions == [[
        ("xack", "analysis:jobs", "audio-workers", "1-0"),
        ("xdel", "analysis:jobs", "1-0"),
    ]]


def test_database_failure_recording_input_error_leaves_job_pending(monkeypatch):
    redis = FakeRedis()
    config = replace(make_config(), worker_once=False)
    monkeypatch.setattr("worker_audio.__main__.mark_processing", lambda *_: None)
    monkeypatch.setattr("worker_audio.processor.download_object", lambda *_: b"")

    def unavailable(*_):
        raise OSError("database unavailable")

    monkeypatch.setattr("worker_audio.__main__.mark_failed", unavailable)
    process_message(redis, config, "1-0", {"sessionId": "session-1", "objectKey": "audio"})

    assert redis.transactions == []
    assert redis.dlq_entries == []


def test_libsndfile_read_error_marks_input_unreadable(monkeypatch):
    import soundfile as sf

    redis = FakeRedis()
    config = replace(make_config(), max_audio_duration_s=3)
    failures = []
    monkeypatch.setattr("worker_audio.__main__.mark_processing", lambda *_: None)
    monkeypatch.setattr("worker_audio.processor.download_object", lambda *_: oversized_wav())
    monkeypatch.setattr("worker_audio.__main__.mark_failed", lambda _, *args: failures.append(args))

    def malformed(*_, **__):
        raise sf.LibsndfileError(3)

    monkeypatch.setattr(sf.SoundFile, "read", malformed)
    process_message(redis, config, "1-0", {"sessionId": "session-1", "objectKey": "audio"})

    assert failures == [("session-1", "audio_unreadable")]
    assert redis.deleted == [("analysis:jobs", "1-0")]
    assert redis.dlq_entries == []


def test_missing_ffmpeg_leaves_job_pending(monkeypatch):
    redis = FakeRedis()
    config = replace(make_config(), worker_once=False)
    monkeypatch.setattr("worker_audio.__main__.mark_processing", lambda *_: None)
    monkeypatch.setattr("worker_audio.processor.download_object", lambda *_: b"corrupt audio")
    monkeypatch.setattr(
        "worker_audio.__main__.mark_failed",
        lambda *_: pytest.fail("missing FFmpeg must remain retryable"),
    )
    monkeypatch.setenv("PATH", "")

    process_message(redis, config, "1-0", {"sessionId": "session-1", "objectKey": "audio"})

    assert redis.transactions == []
    assert redis.dlq_entries == []


def test_main_reclaims_pending_before_blocking_read() -> None:
    source = (REPO_ROOT / "worker-audio/worker_audio/__main__.py").read_text(encoding="utf-8")

    assert source.index("reclaimed_count = process_pending(redis_client, config)") < source.index(
        "messages = redis_client.xreadgroup("
    )


@pytest.fixture
def queued_redis():
    redis_url = os.getenv("REDIS_TEST_URL")
    if not redis_url:
        pytest.skip("REDIS_TEST_URL is required for real Redis tests")
    client = Redis.from_url(redis_url, decode_responses=True)
    prefix = f"srt1-audio:{uuid4()}"
    config = replace(
        make_config(),
        redis_url=redis_url,
        stream=f"{prefix}:jobs",
        dlq_stream=f"{prefix}:dlq",
        xautoclaim_min_idle_ms=0,
        worker_once=False,
    )
    ensure_consumer_group(client, config)
    try:
        yield client, config
    finally:
        client.delete(config.stream, config.dlq_stream)
        client.close()


def enqueue_and_read(client, config):
    fields = {"sessionId": "s-1", "objectKey": "audio.wav", "outboxId": "event-1"}
    job_id = client.xadd(config.stream, fields)
    result = client.xreadgroup(config.group, config.consumer, {config.stream: ">"}, count=1)
    assert result == [[config.stream, [(job_id, fields)]]]
    return job_id, fields


def stub_audio_processing(monkeypatch, *, duplicate=False):
    from worker_audio.processor import AudioMetrics

    monkeypatch.setattr("worker_audio.__main__.is_analysis_job_completed", lambda *_: duplicate)
    monkeypatch.setattr("worker_audio.__main__.mark_processing", lambda *_: None)
    monkeypatch.setattr(
        "worker_audio.__main__.analyze",
        lambda *_: AudioMetrics(1.0, 1.0, 0.0, 220.0, 220.0, 1.0, 10, "test"),
    )
    monkeypatch.setattr("worker_audio.__main__.save_metrics_and_flags", lambda *_, **__: None)


@pytest.mark.parametrize("duplicate", [False, True])
def test_terminal_audio_job_disappears_from_stream_and_pending(queued_redis, monkeypatch, duplicate):
    client, config = queued_redis
    job_id, fields = enqueue_and_read(client, config)
    stub_audio_processing(monkeypatch, duplicate=duplicate)
    if duplicate:
        monkeypatch.setattr("worker_audio.__main__.analyze", lambda *_: pytest.fail("duplicate analyzed"))

    process_message(client, config, job_id, fields)

    assert client.xrange(config.stream, job_id, job_id) == []
    assert client.xpending(config.stream, config.group)["pending"] == 0


def test_exhausted_audio_job_moves_to_dlq_and_disappears(queued_redis, monkeypatch):
    client, config = queued_redis
    config = replace(config, max_retries=1, consumer="worker-2")
    job_id, fields = enqueue_and_read(client, replace(config, consumer="worker-1"))
    monkeypatch.setattr("worker_audio.__main__.mark_failed", lambda *_: None)

    assert process_pending(client, config) == 1

    assert client.xrange(config.stream, job_id, job_id) == []
    assert client.xpending(config.stream, config.group)["pending"] == 0
    assert [entry for _, entry in client.xrange(config.dlq_stream)] == [
        {
            **fields,
            "deliveryCount": "2",
            "failedReason": "max_retries_exceeded",
            "originalMessageId": job_id,
        }
    ]


def test_failed_audio_job_stays_pending_and_is_reclaimed(queued_redis, monkeypatch):
    client, config = queued_redis
    job_id, fields = enqueue_and_read(client, config)
    stub_audio_processing(monkeypatch)

    def unavailable(*_):
        raise IOError("storage unavailable")

    monkeypatch.setattr("worker_audio.__main__.analyze", unavailable)
    process_message(client, config, job_id, fields)

    assert client.xrange(config.stream, job_id, job_id) == [(job_id, fields)]
    assert client.xpending(config.stream, config.group)["pending"] == 1

    stub_audio_processing(monkeypatch)
    assert process_pending(client, replace(config, consumer="worker-2")) == 1
    assert client.xrange(config.stream, job_id, job_id) == []
    assert client.xpending(config.stream, config.group)["pending"] == 0


def crash_audio_worker(config):
    from worker_audio import __main__ as worker

    worker.is_analysis_job_completed = lambda *_: False
    worker.mark_processing = lambda *_: None
    worker.analyze = lambda *_: os._exit(23)
    client = Redis.from_url(config.redis_url, decode_responses=True)
    messages = client.xreadgroup(config.group, config.consumer, {config.stream: ">"}, count=1)
    job_id, fields = messages[0][1][0]
    worker.process_message(client, config, job_id, fields)


def test_audio_worker_exit_during_processing_leaves_job_reclaimable(queued_redis, monkeypatch):
    client, config = queued_redis
    fields = {"sessionId": "s-1", "objectKey": "audio.wav", "outboxId": "event-1"}
    job_id = client.xadd(config.stream, fields)
    child = multiprocessing.get_context("spawn").Process(target=crash_audio_worker, args=(config,))
    child.start()
    child.join(timeout=30)
    if child.is_alive():
        child.kill()
        child.join()
        pytest.fail("worker did not exit")
    assert child.exitcode == 23
    assert client.xrange(config.stream, job_id, job_id) == [(job_id, fields)]
    assert client.xpending(config.stream, config.group)["pending"] == 1

    stub_audio_processing(monkeypatch)
    assert process_pending(client, replace(config, consumer="worker-2")) == 1
    assert client.xrange(config.stream, job_id, job_id) == []
    assert client.xpending(config.stream, config.group)["pending"] == 0
