from __future__ import annotations

import logging
import sys
from typing import Mapping

from redis import Redis
from redis.exceptions import ResponseError

from .config import WorkerConfig, load_config
from .db import mark_failed, mark_processing, save_metrics
from .processor import analyze

logger = logging.getLogger(__name__)


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    config = load_config()
    redis_client = Redis.from_url(config.redis_url, decode_responses=True)
    ensure_consumer_group(redis_client, config)

    while True:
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
        redis_client.xgroup_create(config.stream, config.group, id="$", mkstream=True)
        logger.info("Created Redis consumer group %s on %s", config.group, config.stream)
    except ResponseError as error:
        if "BUSYGROUP" not in str(error):
            raise


def process_message(
    redis_client: Redis,
    config: WorkerConfig,
    message_id: str,
    fields: Mapping[str, str],
) -> None:
    session_id = fields.get("sessionId")
    object_key = fields.get("objectKey")

    if session_id is None or object_key is None:
        raise ValueError("Analysis job is missing sessionId or objectKey")

    try:
        mark_processing(config, session_id)
        metrics = analyze(config, object_key)
        save_metrics(config, session_id, metrics)
        redis_client.xack(config.stream, config.group, message_id)
        logger.info(
            "Analyzed session %s duration_s=%.3f voiced_ratio=%.3f",
            session_id,
            metrics.duration_s,
            metrics.voiced_ratio,
        )
    except Exception:
        logger.exception("Failed to analyze session %s", session_id)
        mark_failed(config, session_id)
        if config.worker_once:
            raise


if __name__ == "__main__":
    sys.exit(main())
