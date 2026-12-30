from __future__ import annotations

import logging
import sys
import time
from typing import Any, Literal, Mapping
from uuid import UUID

from redis import Redis
from redis.exceptions import ResponseError

from .config import WorkerConfig, load_config
from .db import PostgresRagStore
from .models import JobOwnershipError, PermanentJobError
from .pipeline import generate_feedback
from .reindex import run as run_reindex

logger = logging.getLogger(__name__)


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    config = load_config()
    redis_client = Redis.from_url(config.redis_url, decode_responses=True)
    ensure_consumer_group(redis_client, config)

    while True:
        reclaimed_count = process_pending(redis_client, config)
        if reclaimed_count > 0 and config.worker_once:
            return 0

        messages = redis_client.xreadgroup(
            groupname=config.group,
            consumername=config.consumer,
            streams={config.stream: ">"},
            count=1,
            block=config.block_ms,
        )
        if not messages:
            if config.worker_once:
                logger.info("No feedback jobs available before timeout")
                return 0
            continue

        for _stream_name, stream_messages in messages:
            for message_id, fields in stream_messages:
                process_message(redis_client, config, message_id, fields)
                if config.worker_once:
                    return 0


def ensure_consumer_group(redis_client: Redis, config: WorkerConfig) -> None:
    try:
        # id="0-0" so jobs enqueued before this worker first starts are still
        # delivered. Completed jobs are deleted; legacy ACKed entries require
        # the one-time cleanup documented in ADR-003.
        redis_client.xgroup_create(config.stream, config.group, id="0-0", mkstream=True)
        logger.info("Created Redis consumer group %s on %s", config.group, config.stream)
    except ResponseError as error:
        if "BUSYGROUP" not in str(error):
            raise


def process_pending(redis_client: Redis, config: WorkerConfig) -> int:
    next_start_id, reclaimed_messages = xautoclaim(redis_client, config)
    reclaimed_count = 0

    if reclaimed_messages:
        logger.info(
            "Reclaimed %d pending feedback jobs next_start_id=%s",
            len(reclaimed_messages),
            next_start_id,
        )

    for message_id, fields in reclaimed_messages:
        delivery_count = get_delivery_count(redis_client, config, message_id, fields)
        if delivery_count > config.max_retries:
            move_to_dlq(redis_client, config, message_id, fields, delivery_count)
        else:
            process_message(redis_client, config, message_id, fields)
        reclaimed_count += 1

    return reclaimed_count


def xautoclaim(
    redis_client: Redis,
    config: WorkerConfig,
) -> tuple[str, list[tuple[str, dict[str, str]]]]:
    claimed = redis_client.xautoclaim(
        config.stream,
        config.group,
        config.consumer,
        min_idle_time=config.xautoclaim_min_idle_ms,
        start_id="0-0",
        count=config.reclaim_count,
    )
    next_start_id = str(claimed[0])
    messages = [(str(message_id), dict(fields)) for message_id, fields in claimed[1]]
    return next_start_id, messages


def get_delivery_count(
    redis_client: Redis,
    config: WorkerConfig,
    message_id: str,
    fields: Mapping[str, str],
) -> int:
    field_delivery_count = fields.get("delivery_count")
    if field_delivery_count is not None:
        return int(field_delivery_count)

    pending_rows: list[dict[str, Any]] = redis_client.xpending_range(
        config.stream,
        config.group,
        min=message_id,
        max=message_id,
        count=1,
    )
    if not pending_rows:
        return 1

    delivery_count = pending_rows[0].get("times_delivered")
    return int(delivery_count) if delivery_count is not None else 1


def acknowledge_and_delete(redis_client: Redis, config: WorkerConfig, message_id: str) -> None:
    # Each job stream has exactly one consumer group. XDEL removes the payload
    # for every group, so ACK and deletion must happen together after completion.
    with redis_client.pipeline(transaction=True) as pipeline:
        pipeline.xack(config.stream, config.group, message_id)
        pipeline.xdel(config.stream, message_id)
        pipeline.execute()


def record_request_status(
    config: WorkerConfig,
    fields: Mapping[str, str],
    status: Literal["retrying", "succeeded", "failed"],
    reason: str | None = None,
) -> bool:
    if fields.get("type") != "feedback" or "requestId" not in fields:
        return True
    try:
        request_id = UUID(fields["requestId"])
        session_id = UUID(fields.get("sessionId", ""))
    except ValueError:
        # Redis may contain old or malformed payloads.
        return True

    try:
        PostgresRagStore(config).record_request_status(request_id, session_id, status, reason)
    except Exception:
        logger.exception(
            "Could not record %s for feedback request %s; leaving job pending", status, request_id
        )
        return False
    return True


def move_to_dlq(
    redis_client: Redis,
    config: WorkerConfig,
    message_id: str,
    fields: Mapping[str, str],
    delivery_count: int,
    reason: str = "max_retries_exceeded",
) -> bool:
    if not record_request_status(config, fields, "failed", reason):
        return False
    redis_client.xadd(
        config.dlq_stream,
        {
            **fields,
            "deliveryCount": str(delivery_count),
            "failedReason": reason,
            "originalMessageId": message_id,
        },
    )
    acknowledge_and_delete(redis_client, config, message_id)
    logger.warning(
        "Moved feedback job %s to %s after %d deliveries reason=%s",
        message_id,
        config.dlq_stream,
        delivery_count,
        reason,
    )
    return True


def process_message(
    redis_client: Redis,
    config: WorkerConfig,
    message_id: str,
    fields: Mapping[str, str],
) -> None:
    started_at = time.monotonic()
    job_type = fields.get("type")
    try:
        if job_type == "feedback":
            session_id = fields.get("sessionId")
            user_id = fields.get("userId")
            if session_id is None or user_id is None:
                raise ValueError("Feedback job is missing sessionId or userId")
            force = fields.get("force", "false").lower() in {"1", "true", "yes", "on"}
            result = generate_feedback(config, session_id, force=force, user_id=user_id)
            logger.info("Generated feedback for session %s status=%s", session_id, result.status)
        elif job_type == "reindex":
            report = run_reindex(config)
            logger.info(
                "Reindexed KB docs=%d changed=%d chunks=%d embedded=%d deleted=%d",
                report.documents_seen,
                report.documents_changed,
                report.chunks_seen,
                report.chunks_embedded,
                report.documents_deleted,
            )
        else:
            raise ValueError(f"Unsupported feedback job type: {job_type!r}")
        if record_request_status(config, fields, "succeeded"):
            acknowledge_and_delete(redis_client, config, message_id)
    except JobOwnershipError:
        logger.warning(
            "Rejected feedback job %s sessionId=%s userId=%s because userId did not own session",
            message_id,
            fields.get("sessionId"),
            fields.get("userId"),
        )
        acknowledge_and_delete(redis_client, config, message_id)
    except PermanentJobError as error:
        logger.exception("Feedback job %s cannot succeed on a retry", message_id)
        delivery_count = get_delivery_count(redis_client, config, message_id, fields)
        moved = move_to_dlq(redis_client, config, message_id, fields, delivery_count, error.reason)
        if moved and config.worker_once:
            raise
    except Exception:
        logger.exception("Failed to process feedback job %s", message_id)
        recorded = record_request_status(config, fields, "retrying")
        if recorded and config.worker_once:
            raise
    finally:
        logger.debug("Feedback job %s finished in %.3fs", message_id, time.monotonic() - started_at)


if __name__ == "__main__":
    sys.exit(main())
