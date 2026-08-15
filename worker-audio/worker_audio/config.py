from __future__ import annotations

from dataclasses import dataclass
import os

ANALYZER_VERSION = "pyin-1"
CANONICAL_SR = 16_000
FRAME_MS = 128
HOP_MS = 16
FMIN_HZ = 65.0
FMAX_HZ = 1047.0
MIN_VOICED_FRAMES = 3
MAX_AUDIO_DURATION_S = 600.0


@dataclass(frozen=True)
class WorkerConfig:
    redis_url: str
    pg_dsn: str
    stream: str
    group: str
    consumer: str
    bucket: str
    project_id: str | None
    storage_endpoint: str | None
    storage_public_endpoint: str | None
    worker_once: bool
    block_ms: int
    metrics_port: int
    xautoclaim_min_idle_ms: int
    max_retries: int
    dlq_stream: str
    reclaim_count: int
    max_audio_duration_s: float = MAX_AUDIO_DURATION_S


def _optional_env(name: str) -> str | None:
    value = os.getenv(name)
    if value is None or value.strip() == "":
        return None
    return value.rstrip("/")


def _bool_env(name: str, default: bool = False) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.lower() in {"1", "true", "yes", "on"}


def load_config() -> WorkerConfig:
    return WorkerConfig(
        redis_url=os.getenv("REDIS_URL", "redis://localhost:6379/0"),
        pg_dsn=os.getenv("PG_DSN", "postgresql://app:app@localhost:5432/app"),
        stream=os.getenv("ANALYSIS_STREAM", "analysis:jobs"),
        group=os.getenv("ANALYSIS_GROUP", "audio-workers"),
        consumer=os.getenv("ANALYSIS_CONSUMER", f"audio-worker-{os.getpid()}"),
        bucket=os.getenv("GCS_BUCKET", "singruler-local"),
        project_id=_optional_env("GCS_PROJECT_ID"),
        storage_endpoint=_optional_env("STORAGE_ENDPOINT"),
        storage_public_endpoint=_optional_env("STORAGE_PUBLIC_ENDPOINT"),
        worker_once=_bool_env("WORKER_ONCE"),
        block_ms=int(os.getenv("WORKER_BLOCK_MS", "5000")),
        metrics_port=int(os.getenv("WORKER_METRICS_PORT", "8001")),
        xautoclaim_min_idle_ms=int(os.getenv("XAUTOCLAIM_MIN_IDLE_MS", str(5 * 60 * 1000))),
        max_retries=int(os.getenv("ANALYSIS_MAX_RETRIES", "3")),
        dlq_stream=os.getenv("ANALYSIS_DLQ_STREAM", "analysis:dlq"),
        reclaim_count=int(os.getenv("XAUTOCLAIM_COUNT", "10")),
        max_audio_duration_s=float(os.getenv("MAX_AUDIO_DURATION_S", str(MAX_AUDIO_DURATION_S))),
    )
