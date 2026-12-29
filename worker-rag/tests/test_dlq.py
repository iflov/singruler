"""The operator command that lists dead-lettered jobs and puts chosen ones back."""
from __future__ import annotations

from threading import Barrier, Thread

import pytest
from redis import Redis

from test_reclaim import queued_redis  # noqa: F401  (real Redis fixture)
from worker_rag.dlq import requeue, run

JOB = {"type": "feedback", "sessionId": "session-id", "userId": "user-id", "force": "true"}
DEAD = {**JOB, "deliveryCount": "4", "failedReason": "max_retries_exceeded", "originalMessageId": "1-0"}


@pytest.fixture()
def dead_letters(queued_redis):  # noqa: F811
    client, config = queued_redis
    ids = [client.xadd(config.dlq_stream, {**DEAD, "originalMessageId": f"{n}-0"}) for n in (1, 2)]
    return client, config, ids


def test_listing_and_dry_run_change_nothing(dead_letters, capsys) -> None:
    client, config, ids = dead_letters
    before = client.xrange(config.dlq_stream)

    assert run([], client, config) == 0
    listed = capsys.readouterr().out
    assert run([ids[0]], client, config) == 0
    dry_run = capsys.readouterr().out

    for entry_id in ids:
        assert entry_id in listed
    assert "max_retries_exceeded" in listed and "session-id" in listed
    assert "user-id" not in listed
    assert ids[0] in dry_run and ids[1] not in dry_run
    assert client.xrange(config.dlq_stream) == before
    assert client.xlen(config.stream) == 0


def test_execute_moves_only_the_named_entry_and_restores_the_job(dead_letters, capsys) -> None:
    client, config, ids = dead_letters

    assert run([ids[0], "--execute"], client, config) == 0

    assert [fields for _, fields in client.xrange(config.stream)] == [JOB]
    assert [entry_id for entry_id, _ in client.xrange(config.dlq_stream)] == [ids[1]]
    # The same command again finds nothing to move, so the job is not duplicated.
    assert run([ids[0], "--execute"], client, config) == 1
    assert client.xlen(config.stream) == 1


def test_execute_needs_complete_ids_and_the_full_option(dead_letters) -> None:
    client, config, ids = dead_letters
    for argv in (["--execute"], [ids[0].split("-")[0], "--execute"], ["-", "--execute"], ["+", "--execute"],
                 [ids[0], "--e"], [ids[0], "--exec"]):
        with pytest.raises(SystemExit):
            run(argv, client, config)
    assert client.xlen(config.dlq_stream) == 2
    assert client.xlen(config.stream) == 0


def test_two_operators_requeue_an_entry_once(dead_letters) -> None:
    client, config, ids = dead_letters
    barrier, results = Barrier(8), []

    def operate() -> None:
        own = Redis.from_url(config.redis_url, decode_responses=True)
        barrier.wait()
        results.append(requeue(own, config, ids[0]))
        own.close()

    threads = [Thread(target=operate) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert len([result for result in results if result is not None]) == 1
    assert client.xlen(config.stream) == 1
    assert client.xlen(config.dlq_stream) == 1


def test_entry_stays_in_the_dlq_when_the_job_cannot_be_added(dead_letters) -> None:
    client, config, ids = dead_letters
    client.delete(config.stream)
    client.set(config.stream, "not a stream")

    with pytest.raises(Exception, match="WRONGTYPE"):
        requeue(client, config, ids[0])

    assert ids[0] in [entry_id for entry_id, _ in client.xrange(config.dlq_stream)]
