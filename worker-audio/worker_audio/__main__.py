from __future__ import annotations

import logging
import sys
import time
from typing import Any, Mapping

from redis import Redis
from redis.exceptions import ResponseError
from soundfile import LibsndfileError

from .config import WorkerConfig, load_config
from .db import is_analysis_job_completed, mark_failed, mark_processing, save_metrics_and_flags
from .errors import AudioInputError
from . import metrics as worker_metrics
from .processor import analyze
from .rules import apply_rules

logger = logging.getLogger(__name__)


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    config = load_config()
    worker_metrics.start_metrics_server(config.metrics_port)
    logger.info("Started worker metrics server on port %s", config.metrics_port)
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
                logger.info("No analysis jobs available before timeout")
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
            "Reclaimed %d pending analysis jobs next_start_id=%s",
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


def xautoclaim(redis_client: Redis, config: WorkerConfig) -> tuple[str, list[tuple[str, dict[str, str]]]]:
    claimed = redis_client.xautoclaim(
        config.stream,
        config.group,
        config.consumer,
        min_idle_time=config.xautoclaim_min_idle_ms,
        start_id="0-0",
        count=config.reclaim_count,
    )
    next_start_id = str(claimed[0])
    messages = [
        (str(message_id), dict(fields))
        for message_id, fields in claimed[1]
    ]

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


def move_to_dlq(
    redis_client: Redis,
    config: WorkerConfig,
    message_id: str,
    fields: Mapping[str, str],
    delivery_count: int,
) -> None:
    session_id = fields.get("sessionId")
    redis_client.xadd(
        config.dlq_stream,
        {
            **fields,
            "deliveryCount": str(delivery_count),
            "failedReason": "max_retries_exceeded",
            "originalMessageId": message_id,
        },
    )
    if session_id is not None:
        mark_failed(config, session_id, "processing_failed")
    acknowledge_and_delete(redis_client, config, message_id)
    worker_metrics.jobs_failed.inc()
    logger.warning(
        "Moved analysis job %s to %s after %d deliveries",
        message_id,
        config.dlq_stream,
        delivery_count,
    )


def process_message(
    redis_client: Redis,
    config: WorkerConfig,
    message_id: str,
    fields: Mapping[str, str],
) -> None:
    started_at = time.monotonic()
    session_id = fields.get("sessionId")
    object_key = fields.get("objectKey")
    outbox_id = fields.get("outboxId")

    try:
        if session_id is None or object_key is None:
            raise ValueError("Analysis job is missing sessionId or objectKey")

        if outbox_id is not None and is_analysis_job_completed(config, outbox_id):
            acknowledge_and_delete(redis_client, config, message_id)
            logger.info("Skipped completed duplicate analysis outbox event %s", outbox_id)
            return

        mark_processing(config, session_id)
        try:
            metrics = analyze(config, object_key)
        except (AudioInputError, LibsndfileError) as error:
            # SoundFile reads from downloaded bytes in memory. An error here
            # means the opened audio could not be decoded by libsndfile.
            reason = error.failure_reason if isinstance(error, AudioInputError) else "audio_unreadable"
            mark_failed(config, session_id, reason)
            acknowledge_and_delete(redis_client, config, message_id)
            worker_metrics.jobs_failed.inc()
            logger.warning("Rejected audio for session %s (%s): %s", session_id, reason, error)
            return
        flags = apply_rules(metrics)
        save_metrics_and_flags(config, session_id, metrics, flags, outbox_id=outbox_id)
        acknowledge_and_delete(redis_client, config, message_id)
        worker_metrics.jobs_processed.inc()
        logger.info(
            (
                "Analyzed session %s duration_s=%.3f voiced_ratio=%.3f "
                "pitch_stability_cents=%s analyzer_version=%s flags_count=%d"
            ),
            session_id,
            metrics.duration_s,
            metrics.voiced_ratio,
            metrics.pitch_stability_cents,
            metrics.analyzer_version,
            len(flags),
        )
    except Exception:
        worker_metrics.jobs_failed.inc()
        logger.exception("Failed to analyze session %s", session_id)
        if config.worker_once:
            raise
    finally:
        worker_metrics.job_duration.observe(time.monotonic() - started_at)


if __name__ == "__main__":
    sys.exit(main())
