from __future__ import annotations

from worker_audio.config import load_config
from worker_audio import metrics
from prometheus_client import generate_latest


def test_load_config_reads_worker_metrics_port(monkeypatch) -> None:
    monkeypatch.setenv("WORKER_METRICS_PORT", "9101")

    config = load_config()

    assert config.metrics_port == 9101


def test_worker_metrics_are_registered() -> None:
    output = generate_latest(metrics.REGISTRY).decode("utf-8")

    assert "worker_audio_up" in output
    assert "worker_audio_jobs_processed_total" in output
    assert "worker_audio_jobs_failed_total" in output
    assert "worker_audio_job_duration_seconds_bucket" in output
