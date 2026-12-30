from __future__ import annotations

from dataclasses import dataclass
import io

import numpy as np
import soundfile as sf

from .config import ANALYZER_VERSION, MAX_AUDIO_DURATION_S, MIN_VOICED_FRAMES, WorkerConfig
from .decoder import decode_audio_bytes
from .errors import AudioInputError
from .notes import longest_held_frames, melody_width_st, pitch_stability_cents, split_notes
from .pitch import PitchExtractor, PyinPitchExtractor
from .storage import download_object

PITCH_METRIC_DB_COLUMNS = (
    "pitch_stability_cents",
    "f0_min_hz",
    "f0_max_hz",
    "longest_sustain_s",
    "voiced_frame_count",
    "analyzer_version",
)


@dataclass(frozen=True)
class AudioMetrics:
    duration_s: float
    voiced_ratio: float
    pitch_stability_cents: float | None
    f0_min_hz: float | None
    f0_max_hz: float | None
    longest_sustain_s: float | None
    voiced_frame_count: int
    analyzer_version: str
    # Only the rules use this. It is not stored.
    melody_width_st: float | None = None


def analyze(config: WorkerConfig, object_key: str) -> AudioMetrics:
    audio_bytes = download_object(config, object_key)
    return analyze_audio_bytes(audio_bytes, max_duration_s=config.max_audio_duration_s)


def analyze_audio_bytes(
    audio_bytes: bytes,
    pitch_extractor: PitchExtractor | None = None,
    *,
    max_duration_s: float = MAX_AUDIO_DURATION_S,
) -> AudioMetrics:
    try:
        audio_file = sf.SoundFile(io.BytesIO(audio_bytes))
    except sf.LibsndfileError:
        samples, sample_rate = decode_audio_bytes(audio_bytes, max_duration_s)
    else:
        with audio_file:
            encoded_duration_s = float(audio_file.frames / audio_file.samplerate)
            if encoded_duration_s > max_duration_s:
                raise AudioInputError("audio_too_long", f"Audio duration exceeds {max_duration_s:g} seconds")
            samples = audio_file.read(dtype="float32", always_2d=True)
            sample_rate = audio_file.samplerate

    if sample_rate <= 0:
        raise AudioInputError("audio_unreadable", "Audio sample rate must be positive")

    duration_s = float(len(samples) / sample_rate)
    if len(samples) == 0:
        return AudioMetrics(
            duration_s=0.0,
            voiced_ratio=0.0,
            pitch_stability_cents=None,
            f0_min_hz=None,
            f0_max_hz=None,
            longest_sustain_s=None,
            voiced_frame_count=0,
            analyzer_version=ANALYZER_VERSION,
        )

    mono = samples.mean(axis=1)
    voiced_ratio = _estimate_voiced_ratio(mono, sample_rate)
    pitch = (pitch_extractor or PyinPitchExtractor()).extract(mono, sample_rate)
    pitch_metrics = _summarize_pitch_metrics(
        pitch.f0_hz,
        pitch.voiced_flag,
        pitch.hop_s,
        max_duration_s=duration_s,
    )

    return AudioMetrics(
        duration_s=duration_s,
        voiced_ratio=voiced_ratio,
        pitch_stability_cents=pitch_metrics.pitch_stability_cents,
        f0_min_hz=pitch_metrics.f0_min_hz,
        f0_max_hz=pitch_metrics.f0_max_hz,
        longest_sustain_s=pitch_metrics.longest_sustain_s,
        voiced_frame_count=pitch_metrics.voiced_frame_count,
        analyzer_version=ANALYZER_VERSION,
        melody_width_st=pitch_metrics.melody_width_st,
    )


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


@dataclass(frozen=True)
class PitchMetricSummary:
    pitch_stability_cents: float | None
    f0_min_hz: float | None
    f0_max_hz: float | None
    longest_sustain_s: float | None
    voiced_frame_count: int
    melody_width_st: float | None


def _summarize_pitch_metrics(
    f0_hz: np.ndarray,
    voiced_flag: np.ndarray,
    hop_s: float,
    *,
    max_duration_s: float | None = None,
) -> PitchMetricSummary:
    if hop_s <= 0:
        raise ValueError("hop_s must be positive")
    valid_voiced = _valid_voiced_mask(f0_hz, voiced_flag)
    voiced_frame_count = int(np.count_nonzero(valid_voiced))
    f0_min_hz, f0_max_hz = _robust_minmax(f0_hz, valid_voiced)
    notes = split_notes(f0_hz, valid_voiced, hop_s)
    return PitchMetricSummary(
        pitch_stability_cents=pitch_stability_cents(notes, hop_s),
        f0_min_hz=f0_min_hz,
        f0_max_hz=f0_max_hz,
        longest_sustain_s=_longest_sustain_s(notes, hop_s, max_duration_s=max_duration_s),
        voiced_frame_count=voiced_frame_count,
        melody_width_st=melody_width_st(notes, hop_s),
    )


def _valid_voiced_mask(f0_hz: np.ndarray, voiced_flag: np.ndarray) -> np.ndarray:
    f0 = np.asarray(f0_hz, dtype=np.float64)
    voiced = np.asarray(voiced_flag, dtype=bool)
    if f0.shape != voiced.shape:
        raise ValueError("f0_hz and voiced_flag must have identical shapes")
    return voiced & np.isfinite(f0) & (f0 > 0)


def _robust_minmax(f0_hz: np.ndarray, valid_voiced: np.ndarray) -> tuple[float | None, float | None]:
    voiced_f0 = np.asarray(f0_hz, dtype=np.float64)[valid_voiced]
    if voiced_f0.size < MIN_VOICED_FRAMES:
        return None, None
    return float(np.nanpercentile(voiced_f0, 5)), float(np.nanpercentile(voiced_f0, 95))


def _longest_sustain_s(
    notes: list[np.ndarray],
    hop_s: float,
    *,
    max_duration_s: float | None = None,
) -> float | None:
    frames = longest_held_frames(notes)
    if frames < MIN_VOICED_FRAMES:
        return None
    duration_s = float(frames * hop_s)
    return duration_s if max_duration_s is None else min(duration_s, max_duration_s)


def dynamic_range_st(f0_min_hz: float | None, f0_max_hz: float | None) -> float | None:
    if f0_min_hz is None or f0_max_hz is None or f0_min_hz <= 0 or f0_max_hz <= 0:
        return None
    return float(12.0 * np.log2(f0_max_hz / f0_min_hz))
