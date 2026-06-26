from __future__ import annotations

from dataclasses import dataclass
import io

import numpy as np
import soundfile as sf

from .config import WorkerConfig
from .storage import download_object


@dataclass(frozen=True)
class AudioMetrics:
    duration_s: float
    voiced_ratio: float


def analyze(config: WorkerConfig, object_key: str) -> AudioMetrics:
    audio_bytes = download_object(config, object_key)
    return analyze_audio_bytes(audio_bytes)


def analyze_audio_bytes(audio_bytes: bytes) -> AudioMetrics:
    with sf.SoundFile(io.BytesIO(audio_bytes)) as audio_file:
        samples = audio_file.read(dtype="float32", always_2d=True)
        sample_rate = audio_file.samplerate

    if sample_rate <= 0:
        raise ValueError("Audio sample rate must be positive")

    duration_s = float(len(samples) / sample_rate)
    if len(samples) == 0:
        return AudioMetrics(duration_s=0.0, voiced_ratio=0.0)

    mono = samples.mean(axis=1)
    voiced_ratio = _estimate_voiced_ratio(mono, sample_rate)

    return AudioMetrics(duration_s=duration_s, voiced_ratio=voiced_ratio)


def _estimate_voiced_ratio(samples: np.ndarray, sample_rate: int) -> float:
    frame_size = max(1, int(sample_rate * 0.02))
    frame_count = int(np.ceil(len(samples) / frame_size))
    if frame_count == 0:
        return 0.0

    rms_values: list[float] = []
    for index in range(frame_count):
        start = index * frame_size
        frame = samples[start : start + frame_size]
        if len(frame) == 0:
            continue
        rms_values.append(float(np.sqrt(np.mean(np.square(frame), dtype=np.float64))))

    if not rms_values:
        return 0.0

    rms = np.asarray(rms_values, dtype=np.float64)
    peak = float(np.max(rms))
    if peak <= 1e-8:
        return 0.0

    threshold = max(1e-4, peak * 0.1)
    voiced = np.count_nonzero(rms >= threshold)
    return float(voiced / len(rms))
