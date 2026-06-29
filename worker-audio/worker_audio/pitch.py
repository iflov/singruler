from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol

import numpy as np

from .config import CANONICAL_SR, FMAX_HZ, FMIN_HZ, FRAME_MS, HOP_MS


@dataclass(frozen=True)
class PitchResult:
    f0_hz: np.ndarray
    voiced_flag: np.ndarray
    hop_s: float


class PitchExtractor(Protocol):
    def extract(self, samples: np.ndarray, sample_rate: int) -> PitchResult:
        """Return f0 in Hz for voiced frames, with unvoiced frames represented as NaN."""


class PyinPitchExtractor:
    def extract(self, samples: np.ndarray, sample_rate: int) -> PitchResult:
        if sample_rate <= 0:
            raise ValueError("Audio sample rate must be positive")

        mono = _to_mono_float32(samples)
        normalized = _resample_to_canonical(mono, sample_rate)

        if normalized.size == 0:
            return PitchResult(
                f0_hz=np.asarray([], dtype=np.float64),
                voiced_flag=np.asarray([], dtype=bool),
                hop_s=HOP_MS / 1000.0,
            )

        import librosa

        frame_length = _ms_to_samples(FRAME_MS, CANONICAL_SR)
        hop_length = _ms_to_samples(HOP_MS, CANONICAL_SR)
        f0, voiced_flag, _voiced_prob = librosa.pyin(
            normalized,
            fmin=FMIN_HZ,
            fmax=FMAX_HZ,
            frame_length=frame_length,
            hop_length=hop_length,
            sr=CANONICAL_SR,
            fill_na=np.nan,
        )

        return PitchResult(
            f0_hz=np.asarray(f0, dtype=np.float64),
            voiced_flag=np.asarray(voiced_flag, dtype=bool),
            hop_s=HOP_MS / 1000.0,
        )


def _ms_to_samples(milliseconds: int, sample_rate: int) -> int:
    return max(1, int(round(sample_rate * milliseconds / 1000.0)))


def _to_mono_float32(samples: np.ndarray) -> np.ndarray:
    audio = np.asarray(samples, dtype=np.float32)
    if audio.ndim == 0:
        return audio.reshape(1)
    if audio.ndim == 1:
        return audio
    return np.mean(audio, axis=1, dtype=np.float32)


def _resample_to_canonical(samples: np.ndarray, sample_rate: int) -> np.ndarray:
    if sample_rate == CANONICAL_SR:
        return samples.astype(np.float32, copy=False)

    import librosa

    return np.asarray(
        librosa.resample(samples, orig_sr=sample_rate, target_sr=CANONICAL_SR),
        dtype=np.float32,
    )
