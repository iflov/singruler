"""Frame-level formant estimates using linear predictive coding (LPC)."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol

import numpy as np


@dataclass(frozen=True)
class FormantFrames:
    times_s: np.ndarray
    f1_hz: np.ndarray
    f2_hz: np.ndarray
    rms: np.ndarray
    hop_s: float


class FormantExtractor(Protocol):
    def extract(self, samples: np.ndarray, sample_rate: int) -> FormantFrames:
        """Return frame centers, paired formant estimates (NaN if absent), and RMS."""


class LpcFormantExtractor:
    """Estimate the first two resonances of the LPC spectral envelope."""

    def extract(self, samples: np.ndarray, sample_rate: int) -> FormantFrames:
        import librosa

        if sample_rate <= 0:
            raise ValueError("Audio sample rate must be positive")
        audio = np.asarray(samples, dtype=np.float64)
        if audio.ndim == 2:
            audio = np.mean(audio, axis=1)
        if audio.ndim != 1:
            raise ValueError("Audio must be mono or have channels in the second dimension")
        if not np.all(np.isfinite(audio)):
            raise ValueError("Audio samples must be finite")

        # A 5 kHz analysis ceiling and 50 ms windows match the local option probe.
        analysis_rate = 10_000
        if audio.size and sample_rate != analysis_rate:
            audio = librosa.resample(audio, orig_sr=sample_rate, target_sr=analysis_rate)
        window_length = 500
        hop_length = 100
        starts = np.arange(0, audio.size - window_length + 1, hop_length)
        times = (starts + window_length / 2) / analysis_rate
        f1 = np.full(starts.size, np.nan)
        f2 = np.full(starts.size, np.nan)
        rms = np.zeros(starts.size)
        window = np.hamming(window_length)
        emphasized = audio.copy()
        emphasized[1:] -= 0.97 * audio[:-1]

        for index, start in enumerate(starts):
            frame = audio[start : start + window_length]
            rms[index] = np.sqrt(np.mean(frame**2))
            if rms[index] == 0:
                continue
            weighted = emphasized[start : start + window_length] * window
            # A nearly isolated tone cannot constrain two resonances. The
            # five bins cover one Hamming-window main lobe (20 Hz per bin).
            power = np.abs(np.fft.rfft(weighted)) ** 2
            strongest = int(np.argmax(power))
            dominant_power = np.sum(power[max(0, strongest - 2) : strongest + 3])
            if dominant_power >= 0.95 * np.sum(power):
                continue
            try:
                coefficients = librosa.lpc(weighted, order=10)
                roots = np.roots(coefficients)
            except (FloatingPointError, np.linalg.LinAlgError):
                continue
            roots = roots[(roots.imag > 0) & (np.abs(roots) < 1)]
            frequencies = np.angle(roots) * analysis_rate / (2 * np.pi)
            bandwidths = -np.log(np.abs(roots)) * analysis_rate / np.pi
            resonances = np.sort(frequencies[(frequencies > 150) & (bandwidths < 500)])
            if resonances.size >= 2:
                f1[index], f2[index] = resonances[:2]

        return FormantFrames(times, f1, f2, rms, hop_length / analysis_rate)
