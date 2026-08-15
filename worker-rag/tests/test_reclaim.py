from __future__ import annotations

from pathlib import Path
from typing import Mapping

import pytest

from worker_rag.__main__ import ensure_consumer_group, process_pending
from worker_rag.config import EMBEDDING_DIM, GENERATION_MODEL, WorkerConfig

REPO_ROOT = Path(__file__).resolve().parents[2]


def make_config(max_retries: int = 3) -> WorkerConfig:
    return WorkerConfig(
        block_ms=1,
        consumer="worker-1",
        embedding_dim=EMBEDDING_DIM,
        embedding_model="text-embedding-3-large",
        fake_providers=True,
        generation_model=GENERATION_MODEL,
        group="rag-workers",
        kb_dir="kb",
        openai_api_key=None,
        pg_dsn="postgresql://app:app@localhost:5432/app",
        redis_url="redis://localhost:6379/0",
        retrieve_k=6,
        rrf_k=60,
        similarity_threshold=0.30,
        stream="feedback:jobs",
        top_k=4,
        vertex_location="us-central1",
        vertex_project="project",
        worker_once=True,
        xautoclaim_min_idle_ms=300_000,
        max_retries=max_retries,
        dlq_stream="feedback:dlq",
        reclaim_count=10,
    )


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


class FakeGroupRedis:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, str, bool]] = []

    def xgroup_create(self, stream: str, group: str, *, id: str, mkstream: bool) -> bool:
        self.calls.append((stream, group, id, mkstream))
        return True


def test_new_consumer_group_reads_jobs_queued_before_worker_start() -> None:
    redis = FakeGroupRedis()

    ensure_consumer_group(redis, make_config())

    assert redis.calls == [("feedback:jobs", "rag-workers", "0-0", True)]


def test_process_pending_reprocesses_reclaimed_messages(monkeypatch: pytest.MonkeyPatch) -> None:
    redis = FakeRedis(
        messages=[("1782379900000-0", {"type": "feedback", "sessionId": "s-1", "userId": "u-1"})],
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

    monkeypatch.setattr("worker_rag.__main__.process_message", fake_process_message)

    assert process_pending(redis, make_config()) == 1
    assert processed == [
        ("1782379900000-0", {"type": "feedback", "sessionId": "s-1", "userId": "u-1"})
    ]
    assert redis.dlq_entries == []
    assert redis.acked == []


def test_process_pending_moves_exhausted_messages_to_dlq(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    redis = FakeRedis(
        messages=[("1782379900000-1", {"type": "feedback", "sessionId": "s-2", "userId": "u-2"})],
        delivery_count=4,
    )
    processed: list[str] = []
    monkeypatch.setattr(
        "worker_rag.__main__.process_message",
        lambda *_args: processed.append("called"),
    )

    assert process_pending(redis, make_config(max_retries=3)) == 1
    assert processed == []
    assert redis.acked == [("feedback:jobs", "rag-workers", "1782379900000-1")]
    assert redis.dlq_entries == [
        (
            "feedback:dlq",
            {
                "deliveryCount": "4",
                "failedReason": "max_retries_exceeded",
                "originalMessageId": "1782379900000-1",
                "sessionId": "s-2",
                "type": "feedback",
                "userId": "u-2",
            },
        )
    ]


def test_process_pending_ignores_empty_reclaim_result(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    redis = FakeRedis(messages=[])
    monkeypatch.setattr(
        "worker_rag.__main__.process_message",
        lambda *_args: pytest.fail("no message should be processed"),
    )

    assert process_pending(redis, make_config()) == 0
    assert redis.dlq_entries == []
    assert redis.acked == []


def test_main_reclaims_pending_before_blocking_read() -> None:
    source = (REPO_ROOT / "worker-rag/worker_rag/__main__.py").read_text(encoding="utf-8")

    assert source.index("reclaimed_count = process_pending(redis_client, config)") < source.index(
        "messages = redis_client.xreadgroup("
    )
