from __future__ import annotations

from prometheus_client import CollectorRegistry, Counter, Gauge, Histogram, start_http_server

REGISTRY = CollectorRegistry(auto_describe=True)

worker_up = Gauge(
    "worker_audio_up",
    "Worker startup complete",
    registry=REGISTRY,
)
jobs_processed = Counter(
    "worker_audio_jobs_processed_total",
    "Number of audio analysis jobs processed successfully",
    registry=REGISTRY,
)
jobs_failed = Counter(
    "worker_audio_jobs_failed_total",
    "Number of audio analysis jobs that failed",
    registry=REGISTRY,
)
job_duration = Histogram(
    "worker_audio_job_duration_seconds",
    "Audio analysis job duration in seconds",
    buckets=[1, 2, 5, 10, 30, 60, 120],
    registry=REGISTRY,
)


def start_metrics_server(port: int) -> None:
    start_http_server(port, registry=REGISTRY)
    worker_up.set(1)
