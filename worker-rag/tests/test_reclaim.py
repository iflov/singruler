from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from functools import partial
from typing import Mapping
import multiprocessing
import os
from urllib.error import URLError
from uuid import uuid4

import psycopg
from psycopg import sql
from psycopg.conninfo import make_conninfo
import pytest
from redis import Redis

from worker_rag.__main__ import ensure_consumer_group, process_message, process_pending
from worker_rag.config import EMBEDDING_DIM, GENERATION_MODEL, WorkerConfig
from worker_rag.dlq import requeue
from worker_rag.models import FeedbackResult, PermanentJobError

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
    assert redis.deleted == []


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
    assert redis.deleted == [("feedback:jobs", "1782379900000-1")]
    assert redis.transactions == [[
        ("xack", "feedback:jobs", "rag-workers", "1782379900000-1"),
        ("xdel", "feedback:jobs", "1782379900000-1"),
    ]]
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


def test_exhausted_job_stays_pending_when_request_status_cannot_be_recorded(monkeypatch):
    fields = {
        "type": "feedback",
        "requestId": str(uuid4()),
        "sessionId": str(uuid4()),
        "userId": str(uuid4()),
    }
    redis = FakeRedis(messages=[("1782379900000-1", fields)], delivery_count=4)

    def unavailable(*_args, **_kwargs):
        raise psycopg.OperationalError("test database unavailable")

    monkeypatch.setattr(psycopg, "connect", unavailable)

    assert process_pending(redis, replace(make_config(), worker_once=False)) == 1
    assert redis.dlq_entries == []
    assert redis.acked == []
    assert redis.deleted == []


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
    assert redis.deleted == []


def test_main_reclaims_pending_before_blocking_read() -> None:
    source = (REPO_ROOT / "worker-rag/worker_rag/__main__.py").read_text(encoding="utf-8")

    assert source.index("reclaimed_count = process_pending(redis_client, config)") < source.index(
        "messages = redis_client.xreadgroup("
    )


@pytest.fixture
def queued_redis():
    redis_url = os.getenv("REDIS_TEST_URL")
    if not redis_url:
        pytest.skip("REDIS_TEST_URL is required for real Redis tests")
    client = Redis.from_url(redis_url, decode_responses=True)
    prefix = f"srt1-rag:{uuid4()}"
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


def enqueue_and_read(client, config, *, user_id="user-id"):
    fields = {"type": "feedback", "sessionId": "session-id", "userId": user_id}
    job_id = client.xadd(config.stream, fields)
    result = client.xreadgroup(config.group, config.consumer, {config.stream: ">"}, count=1)
    assert result == [[config.stream, [(job_id, fields)]]]
    return job_id, fields


@pytest.fixture
def tracked_job(queued_redis):
    dsn = os.getenv("PG_DSN")
    if not dsn:
        pytest.skip("PG_DSN is required for real Postgres tests")
    client, config = queued_redis
    schema = sql.Identifier(f"srt23_{uuid4().hex}")
    scoped_dsn = make_conninfo(dsn, options=f"-c search_path={schema.as_string()}")
    with psycopg.connect(dsn, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE SCHEMA {}").format(schema))
        try:
            with psycopg.connect(scoped_dsn) as conn:
                conn.execute(
                    """
                    CREATE TABLE feedback_requests (
                        id uuid PRIMARY KEY, session_id uuid NOT NULL,
                        status varchar(16) NOT NULL DEFAULT 'queued',
                        failure_reason varchar(32),
                        created_at timestamptz NOT NULL DEFAULT now(),
                        updated_at timestamptz NOT NULL DEFAULT now()
                    )
                    """
                )
            config = replace(config, pg_dsn=scoped_dsn)
            fields = {
                "type": "feedback",
                "requestId": str(uuid4()),
                "sessionId": str(uuid4()),
                "userId": str(uuid4()),
            }
            insert_request(config, fields["requestId"], fields["sessionId"])
            job_id = client.xadd(config.stream, fields)
            assert client.xreadgroup(config.group, config.consumer, {config.stream: ">"}) == [
                [config.stream, [(job_id, fields)]]
            ]
            yield client, config, job_id, fields
        finally:
            admin.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(schema))


def insert_request(config, request_id, session_id):
    with psycopg.connect(config.pg_dsn) as conn:
        conn.execute(
            "INSERT INTO feedback_requests (id, session_id) VALUES (%s, %s)",
            (request_id, session_id),
        )


def request_state(config, request_id):
    with psycopg.connect(config.pg_dsn) as conn:
        return conn.execute(
            "SELECT status, failure_reason, updated_at FROM feedback_requests WHERE id = %s",
            (request_id,),
        ).fetchone()


def report_provider_failure(monkeypatch, error):
    def fail(*_args, **_kwargs):
        raise error

    monkeypatch.setattr("worker_rag.__main__.generate_feedback", fail)


@pytest.mark.parametrize("reason", ["model_not_found", "invalid_response"])
def test_tracked_permanent_error_is_visible_after_first_delivery(tracked_job, monkeypatch, reason):
    client, config, job_id, fields = tracked_job
    report_provider_failure(monkeypatch, PermanentJobError("internal provider output", reason=reason))

    process_message(client, config, job_id, fields)

    assert request_state(config, fields["requestId"])[:2] == ("failed", reason)
    assert client.xpending(config.stream, config.group)["pending"] == 0
    [(dlq_id, _)] = client.xrange(config.dlq_stream)
    assert requeue(client, config, dlq_id) is not None
    report_provider_success(monkeypatch)
    [[_, [(replayed_id, replayed_fields)]]] = client.xreadgroup(
        config.group, config.consumer, {config.stream: ">"}, count=1
    )
    process_message(client, config, replayed_id, replayed_fields)
    assert request_state(config, fields["requestId"])[:2] == ("succeeded", None)


def report_provider_success(monkeypatch):
    monkeypatch.setattr(
        "worker_rag.__main__.generate_feedback",
        lambda _config, session_id, **_: FeedbackResult(
            "feedback-id", session_id, "result", GENERATION_MODEL, "grounded", "hash", [],
        ),
    )


@pytest.mark.parametrize("recovers", [False, True])
def test_tracked_connection_failure_renews_retrying_until_exhaustion_or_success(
    tracked_job, monkeypatch, recovers,
):
    client, config, job_id, fields = tracked_job
    request_id = fields["requestId"]
    previous_time = request_state(config, request_id)[2]
    report_provider_failure(monkeypatch, URLError(ConnectionRefusedError("test model unavailable")))

    process_message(client, config, job_id, fields)
    status, reason, first_failure = request_state(config, request_id)
    assert (status, reason) == ("retrying", None)
    assert first_failure > previous_time
    assert process_pending(client, config) == 1
    status, reason, second_failure = request_state(config, request_id)
    assert (status, reason) == ("retrying", None)
    assert second_failure > first_failure
    assert client.xpending(config.stream, config.group)["pending"] == 1

    if recovers:
        report_provider_success(monkeypatch)
    assert process_pending(client, config) == 1
    if not recovers:
        assert process_pending(client, config) == 1
    assert request_state(config, request_id)[:2] == (
        ("succeeded", None) if recovers else ("failed", "max_retries_exceeded")
    )
    assert client.xpending(config.stream, config.group)["pending"] == 0
    assert client.xlen(config.dlq_stream) == (0 if recovers else 1)


def test_exhausted_job_moves_to_dlq_only_after_the_database_recovers(tracked_job):
    client, config, job_id, fields = tracked_job
    config = replace(config, max_retries=1)
    broken = replace(config, pg_dsn=make_conninfo(config.pg_dsn, options="-c search_path=pg_catalog"))

    assert process_pending(client, broken) == 1
    assert client.xrange(config.stream) == [(job_id, fields)]
    assert client.xpending(config.stream, config.group)["pending"] == 1
    assert client.xlen(config.dlq_stream) == 0
    assert request_state(config, fields["requestId"])[:2] == ("queued", None)

    assert process_pending(client, config) == 1
    assert request_state(config, fields["requestId"])[:2] == ("failed", "max_retries_exceeded")
    assert client.xpending(config.stream, config.group)["pending"] == 0
    assert client.xrange(config.stream) == []
    assert client.xlen(config.dlq_stream) == 1


def test_success_is_not_acknowledged_until_status_can_be_committed(tracked_job, monkeypatch):
    client, config, job_id, fields = tracked_job
    broken = replace(config, pg_dsn=make_conninfo(config.pg_dsn, options="-c search_path=pg_catalog"))
    report_provider_success(monkeypatch)

    process_message(client, broken, job_id, fields)
    assert client.xrange(config.stream) == [(job_id, fields)]
    assert client.xpending(config.stream, config.group)["pending"] == 1
    assert client.xlen(config.dlq_stream) == 0

    assert process_pending(client, config) == 1
    assert request_state(config, fields["requestId"])[:2] == ("succeeded", None)
    assert client.xpending(config.stream, config.group)["pending"] == 0
    assert client.xrange(config.stream) == []


def test_late_worker_updates_are_scoped_and_cannot_overwrite_success(tracked_job, monkeypatch):
    client, config, job_id, first = tracked_job
    second_id = str(uuid4())
    insert_request(config, second_id, first["sessionId"])
    untouched = request_state(config, second_id)
    report_provider_success(monkeypatch)

    process_message(client, config, job_id, first)
    assert request_state(config, first["requestId"])[:2] == ("succeeded", None)
    assert request_state(config, second_id) == untouched

    error = PermanentJobError("model missing", reason="model_not_found")
    report_provider_failure(monkeypatch, error)
    for fields in (first, {**first, "requestId": second_id, "sessionId": str(uuid4())}):
        late_id = client.xadd(config.stream, fields)
        client.xreadgroup(config.group, config.consumer, {config.stream: ">"}, count=1)
        process_message(client, config, late_id, fields)
    assert request_state(config, first["requestId"])[:2] == ("succeeded", None)
    assert request_state(config, second_id) == untouched


def test_legacy_or_malformed_request_id_does_not_require_the_status_table(queued_redis, monkeypatch):
    client, config = queued_redis
    report_provider_success(monkeypatch)
    for extra_fields in ({}, {"requestId": "not-a-uuid"}):
        fields = {
            "type": "feedback", "sessionId": str(uuid4()), "userId": str(uuid4()), **extra_fields,
        }
        job_id = client.xadd(config.stream, fields)
        client.xreadgroup(config.group, config.consumer, {config.stream: ">"}, count=1)
        process_message(client, config, job_id, fields)
    assert client.xpending(config.stream, config.group)["pending"] == 0
    assert client.xrange(config.stream) == []


def stub_feedback(monkeypatch, *, cached=False):
    from test_pipeline import MemoryFeedbackStore, candidate
    from worker_rag.embedding import FakeEmbedding
    from worker_rag.generation import FakeGeneration
    from worker_rag.models import FeedbackResult
    from worker_rag.pipeline import generate_feedback, hash_flags

    store = MemoryFeedbackStore(
        vector_candidates=[candidate("a", vector_similarity=0.9)],
        trgm_candidates=[],
    )
    if cached:
        store.cached = FeedbackResult(
            "cached-id", "session-id", "cached", GENERATION_MODEL,
            "grounded", hash_flags(store.flags), ["a"],
        )
    generation = FakeGeneration(cited_chunk_ids=["a"])
    monkeypatch.setattr(
        "worker_rag.__main__.generate_feedback",
        partial(generate_feedback, store=store, embedding_port=FakeEmbedding(), generation_port=generation),
    )
    return generation


@pytest.mark.parametrize("outcome", ["grounded", "cached", "rejected"])
def test_terminal_feedback_job_disappears_from_stream_and_pending(queued_redis, monkeypatch, caplog, outcome):
    client, config = queued_redis
    user_id = "wrong-user" if outcome == "rejected" else "user-id"
    job_id, fields = enqueue_and_read(client, config, user_id=user_id)
    generation = stub_feedback(monkeypatch, cached=outcome == "cached")

    process_message(client, config, job_id, fields)

    assert client.xrange(config.stream, job_id, job_id) == []
    assert client.xpending(config.stream, config.group)["pending"] == 0
    assert generation.calls == (1 if outcome == "grounded" else 0)
    assert client.xlen(config.dlq_stream) == 0
    if outcome == "rejected":
        warning = next(record for record in caplog.records if record.levelname == "WARNING")
        assert job_id in warning.getMessage()
        assert "sessionId=session-id" in warning.getMessage()
        assert "userId=wrong-user" in warning.getMessage()


def test_reindex_job_disappears_from_stream_and_pending(queued_redis, monkeypatch):
    from worker_rag.models import ReindexReport

    client, config = queued_redis
    fields = {"type": "reindex", "userId": "u-1"}
    job_id = client.xadd(config.stream, fields)
    client.xreadgroup(config.group, config.consumer, {config.stream: ">"}, count=1)
    monkeypatch.setattr("worker_rag.__main__.run_reindex", lambda *_: ReindexReport(1, 1, 1, 1, 0))

    process_message(client, config, job_id, fields)

    assert client.xrange(config.stream, job_id, job_id) == []
    assert client.xpending(config.stream, config.group)["pending"] == 0


def test_exhausted_feedback_job_moves_to_dlq_and_disappears(queued_redis):
    client, config = queued_redis
    config = replace(config, max_retries=1, consumer="worker-2")
    job_id, fields = enqueue_and_read(client, replace(config, consumer="worker-1"))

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


def test_failed_feedback_job_stays_pending_and_is_reclaimed(queued_redis, monkeypatch):
    client, config = queued_redis
    job_id, fields = enqueue_and_read(client, config)

    def unavailable(*_, **__):
        raise IOError("provider unavailable")

    monkeypatch.setattr("worker_rag.__main__.generate_feedback", unavailable)
    process_message(client, config, job_id, fields)

    assert client.xrange(config.stream, job_id, job_id) == [(job_id, fields)]
    assert client.xpending(config.stream, config.group)["pending"] == 1

    stub_feedback(monkeypatch)
    assert process_pending(client, replace(config, consumer="worker-2")) == 1
    assert client.xrange(config.stream, job_id, job_id) == []
    assert client.xpending(config.stream, config.group)["pending"] == 0


@pytest.mark.parametrize("reason", ["model_not_found", "invalid_response"])
def test_permanent_failure_moves_to_dlq_without_a_retry(queued_redis, monkeypatch, reason):
    client, config = queued_redis
    job_id, fields = enqueue_and_read(client, config)
    calls = []

    def permanent(*_, **__):
        calls.append(1)
        raise PermanentJobError("will not heal", reason=reason)

    monkeypatch.setattr("worker_rag.__main__.generate_feedback", permanent)
    process_message(client, config, job_id, fields)

    assert client.xrange(config.stream) == []
    assert client.xpending(config.stream, config.group)["pending"] == 0
    assert [entry for _, entry in client.xrange(config.dlq_stream)] == [
        {**fields, "deliveryCount": "1", "failedReason": reason, "originalMessageId": job_id}
    ]
    assert process_pending(client, config) == 0
    assert calls == [1]


def test_permanent_failure_in_worker_once_mode_is_stored_and_still_raised(queued_redis, monkeypatch):
    client, config = queued_redis
    config = replace(config, worker_once=True)
    job_id, fields = enqueue_and_read(client, config)

    def permanent(*_, **__):
        raise PermanentJobError("will not heal", reason="model_not_found")

    monkeypatch.setattr("worker_rag.__main__.generate_feedback", permanent)
    with pytest.raises(PermanentJobError):
        process_message(client, config, job_id, fields)

    assert client.xlen(config.dlq_stream) == 1
    assert client.xpending(config.stream, config.group)["pending"] == 0


def crash_rag_worker(config):
    from worker_rag import __main__ as worker

    worker.generate_feedback = lambda *_, **__: os._exit(23)
    client = Redis.from_url(config.redis_url, decode_responses=True)
    messages = client.xreadgroup(config.group, config.consumer, {config.stream: ">"}, count=1)
    job_id, fields = messages[0][1][0]
    worker.process_message(client, config, job_id, fields)


def test_rag_worker_exit_during_processing_leaves_job_reclaimable(queued_redis, monkeypatch):
    client, config = queued_redis
    fields = {"type": "feedback", "sessionId": "session-id", "userId": "user-id"}
    job_id = client.xadd(config.stream, fields)
    child = multiprocessing.get_context("spawn").Process(target=crash_rag_worker, args=(config,))
    child.start()
    child.join(timeout=30)
    if child.is_alive():
        child.kill()
        child.join()
        pytest.fail("worker did not exit")
    assert child.exitcode == 23
    assert client.xrange(config.stream, job_id, job_id) == [(job_id, fields)]
    assert client.xpending(config.stream, config.group)["pending"] == 1

    stub_feedback(monkeypatch)
    assert process_pending(client, replace(config, consumer="worker-2")) == 1
    assert client.xrange(config.stream, job_id, job_id) == []
    assert client.xpending(config.stream, config.group)["pending"] == 0
