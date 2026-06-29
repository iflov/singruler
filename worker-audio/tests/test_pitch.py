from __future__ import annotations

import io
import math
from collections.abc import Callable
import wave

import numpy as np
import pytest
import soundfile as sf

from worker_audio.config import ANALYZER_VERSION
from worker_audio.pitch import PyinPitchExtractor
from worker_audio.processor import analyze_audio_bytes, dynamic_range_st


def wav_bytes(samples: np.ndarray, sample_rate: int) -> bytes:
    pcm = np.clip(samples, -1.0, 1.0)
    pcm16 = (pcm * 32767).astype("<i2")
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(sample_rate)
        wav.writeframes(pcm16.tobytes())
    return buffer.getvalue()


def read_wav_bytes(audio_bytes: bytes) -> tuple[np.ndarray, int]:
    samples, sample_rate = sf.read(io.BytesIO(audio_bytes), dtype="float32")
    return np.asarray(samples, dtype=np.float32), int(sample_rate)


def sine_wave(frequency_hz: float, duration_s: float, sample_rate: int, gain: float = 0.5) -> np.ndarray:
    t = np.arange(int(sample_rate * duration_s), dtype=np.float64) / sample_rate
    return (gain * np.sin(2 * math.pi * frequency_hz * t)).astype(np.float32)


def glissando_linear_hz(
    start_hz: float,
    end_hz: float,
    duration_s: float,
    sample_rate: int,
    gain: float = 0.5,
) -> np.ndarray:
    t = np.arange(int(sample_rate * duration_s), dtype=np.float64) / sample_rate
    sweep_rate = (end_hz - start_hz) / duration_s
    phase = 2 * math.pi * (start_hz * t + 0.5 * sweep_rate * np.square(t))
    return (gain * np.sin(phase)).astype(np.float32)


def metric_delta(base: float | None, other: float | None) -> float:
    assert base is not None
    assert other is not None
    return abs(base - other)


def test_pyin_extracts_440hz_sine_with_stable_sustain() -> None:
    sample_rate = 16_000
    samples = sine_wave(440.0, 3.0, sample_rate)
    result = PyinPitchExtractor().extract(samples, sample_rate)
    voiced_f0 = result.f0_hz[result.voiced_flag & np.isfinite(result.f0_hz)]
    metrics = analyze_audio_bytes(wav_bytes(samples, sample_rate))

    assert abs(float(np.nanmedian(voiced_f0)) - 440.0) <= 5.0
    assert metrics.pitch_stability_cents is not None
    assert metrics.pitch_stability_cents <= 5.0
    assert metrics.longest_sustain_s is not None
    assert 2.9 <= metrics.longest_sustain_s <= 3.0
    assert metrics.f0_min_hz is not None
    assert metrics.f0_max_hz is not None
    assert (dynamic_range_st(metrics.f0_min_hz, metrics.f0_max_hz) or 0.0) <= 1.0
    assert metrics.analyzer_version == ANALYZER_VERSION


def test_pyin_extracts_linear_hz_glissando_range() -> None:
    sample_rate = 16_000
    samples = glissando_linear_hz(220.0, 440.0, 3.0, sample_rate)
    metrics = analyze_audio_bytes(wav_bytes(samples, sample_rate))
    range_st = dynamic_range_st(metrics.f0_min_hz, metrics.f0_max_hz)

    assert metrics.f0_min_hz is not None
    assert 215.0 <= metrics.f0_min_hz <= 235.0
    assert metrics.f0_max_hz is not None
    assert 420.0 <= metrics.f0_max_hz <= 460.0
    assert range_st is not None
    assert 10.5 <= range_st <= 13.0


@pytest.mark.parametrize(
    ("name", "perturb"),
    [
        ("gain_minus_6db", lambda samples, sr: samples * 0.5),
        ("gain_plus_6db", lambda samples, sr: np.clip(samples * 2.0, -1.0, 1.0)),
        ("trim_5ms", lambda samples, sr: samples[int(sr * 0.005) :]),
        (
            "white_noise_minus_40db",
            lambda samples, sr: samples
            + np.random.default_rng(42).normal(0.0, 0.005, size=samples.shape).astype(np.float32),
        ),
        ("wav_reencode", lambda samples, sr: read_wav_bytes(wav_bytes(samples, sr))[0]),
    ],
)
def test_sine_metrics_are_stable_under_small_perturbations(
    name: str,
    perturb: Callable[[np.ndarray, int], np.ndarray],
) -> None:
    sample_rate = 16_000
    base_samples = sine_wave(440.0, 3.0, sample_rate)
    base = analyze_audio_bytes(wav_bytes(base_samples, sample_rate))
    changed_samples = perturb(base_samples, sample_rate)
    changed = analyze_audio_bytes(wav_bytes(changed_samples, sample_rate))

    assert metric_delta(base.f0_min_hz, changed.f0_min_hz) <= 10.0, name
    assert metric_delta(base.f0_max_hz, changed.f0_max_hz) <= 10.0, name
    assert metric_delta(base.pitch_stability_cents, changed.pitch_stability_cents) <= 3.0, name
    assert metric_delta(
        dynamic_range_st(base.f0_min_hz, base.f0_max_hz),
        dynamic_range_st(changed.f0_min_hz, changed.f0_max_hz),
    ) <= 1.0, name
    assert metric_delta(base.longest_sustain_s, changed.longest_sustain_s) <= 0.1, name


def test_metrics_are_stable_across_common_input_sample_rates() -> None:
    base = analyze_audio_bytes(wav_bytes(sine_wave(440.0, 3.0, 44_100), 44_100))
    other = analyze_audio_bytes(wav_bytes(sine_wave(440.0, 3.0, 48_000), 48_000))

    assert metric_delta(base.f0_min_hz, other.f0_min_hz) <= 10.0
    assert metric_delta(base.f0_max_hz, other.f0_max_hz) <= 10.0
    assert metric_delta(base.pitch_stability_cents, other.pitch_stability_cents) <= 3.0
    assert metric_delta(
        dynamic_range_st(base.f0_min_hz, base.f0_max_hz),
        dynamic_range_st(other.f0_min_hz, other.f0_max_hz),
    ) <= 1.0


def test_mixed_silence_uses_voiced_frames_and_short_silence_is_null() -> None:
    sample_rate = 16_000
    silence = np.zeros(int(sample_rate * 1.0), dtype=np.float32)
    voiced = glissando_linear_hz(220.0, 440.0, 2.0, sample_rate)
    mixed = np.concatenate([silence, voiced, silence])

    mixed_metrics = analyze_audio_bytes(wav_bytes(mixed, sample_rate))
    assert mixed_metrics.voiced_frame_count > 0
    assert mixed_metrics.f0_min_hz is not None
    assert mixed_metrics.f0_max_hz is not None

    short_silence = np.zeros(int(sample_rate * 0.05), dtype=np.float32)
    silence_metrics = analyze_audio_bytes(wav_bytes(short_silence, sample_rate))
    assert silence_metrics.voiced_frame_count == 0
    assert silence_metrics.pitch_stability_cents is None
    assert silence_metrics.f0_min_hz is None
    assert silence_metrics.f0_max_hz is None
    assert silence_metrics.longest_sustain_s is None


def test_identical_bytes_are_deterministic_regression_guard() -> None:
    sample_rate = 16_000
    audio = wav_bytes(sine_wave(440.0, 3.0, sample_rate), sample_rate)

    first = analyze_audio_bytes(audio)
    second = analyze_audio_bytes(audio)

    assert first == second
