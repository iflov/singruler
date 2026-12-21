"""Recording-level formant estimates and explicit unavailable results."""
from __future__ import annotations

from dataclasses import asdict, dataclass
import json
from typing import Literal

import numpy as np

from .formant import FormantExtractor, LpcFormantExtractor
from .pitch import PitchExtractor, PitchResult, PyinPitchExtractor


MAX_F0_HZ = 350.0
MIN_VALID_DURATION_S = 0.5
MIN_VALID_FRACTION = 0.5


@dataclass(frozen=True)
class FormantEstimate:
    status: Literal["추정", "측정 불가"]
    reason: str | None = None
    f0_hz: float | None = None
    f1_hz: float | None = None
    f2_hz: float | None = None
    valid_duration_s: float = 0.0

    def to_json(self) -> str:
        return json.dumps(asdict(self), ensure_ascii=False, allow_nan=False, indent=2)


class FormantAnalyzer:
    def __init__(
        self,
        pitch_extractor: PitchExtractor | None = None,
        formant_extractor: FormantExtractor | None = None,
    ) -> None:
        self.pitch_extractor = pitch_extractor if pitch_extractor is not None else PyinPitchExtractor()
        self.formant_extractor = (
            formant_extractor if formant_extractor is not None else LpcFormantExtractor()
        )

    def analyze(self, samples: np.ndarray, sample_rate: int) -> FormantEstimate:
        if sample_rate <= 0:
            raise ValueError("Audio sample rate must be positive")
        audio = np.asarray(samples, dtype=np.float32)
        if audio.ndim == 2:
            audio = np.mean(audio, axis=1)
        if audio.ndim != 1:
            raise ValueError("Audio must be mono or have channels in the second dimension")
        if not np.all(np.isfinite(audio)):
            return FormantEstimate("측정 불가", "오디오에 유한하지 않은 샘플이 있습니다.")
        if audio.size / sample_rate < MIN_VALID_DURATION_S:
            return FormantEstimate("측정 불가", "녹음이 너무 짧습니다 (최소 0.5초).")
        if np.max(np.abs(audio)) < 1e-5:
            return FormantEstimate("측정 불가", "무음 또는 신호가 너무 약합니다.")

        pitch = self.pitch_extractor.extract(audio, sample_rate)
        voiced = pitch.voiced_flag & np.isfinite(pitch.f0_hz) & (pitch.f0_hz > 0)
        if np.count_nonzero(voiced) * pitch.hop_s < MIN_VALID_DURATION_S:
            return FormantEstimate("측정 불가", "유효한 유성 구간이 부족합니다 (잡음 또는 짧은 발성).")
        coarse_f0 = float(np.median(pitch.f0_hz[voiced]))
        f0 = _boundary_pitch(audio, sample_rate, pitch, voiced, coarse_f0)
        if f0 > MAX_F0_HZ:
            return FormantEstimate("측정 불가", "대표 F0 추정값이 350 Hz를 초과합니다.", f0_hz=f0)

        frames = self.formant_extractor.extract(audio, sample_rate)
        if frames.times_s.size == 0:
            return FormantEstimate("측정 불가", "유효한 공명 구간이 부족합니다.", f0_hz=f0)
        pitch_indices = np.rint(frames.times_s / pitch.hop_s).astype(int)
        pitch_indices = np.clip(pitch_indices, 0, pitch.f0_hz.size - 1)
        active = frames.rms >= max(1e-5, float(np.max(frames.rms)) * 10 ** (-30 / 20))
        # If the representative pitch was resolved at the boundary, retain its
        # original pYIN bin but discard frames assigned to still higher bins.
        frame_pitch_limit = max(MAX_F0_HZ, coarse_f0)
        eligible = voiced[pitch_indices] & active & (pitch.f0_hz[pitch_indices] <= frame_pitch_limit)
        valid = eligible & np.isfinite(frames.f1_hz) & np.isfinite(frames.f2_hz)
        if np.any(valid):
            f1_center = np.median(frames.f1_hz[valid])
            f2_center = np.median(frames.f2_hz[valid])
            valid &= np.abs(frames.f1_hz - f1_center) <= 0.20 * f1_center
            valid &= np.abs(frames.f2_hz - f2_center) <= 0.20 * f2_center

        valid_count = int(np.count_nonzero(valid))
        valid_duration = valid_count * frames.hop_s
        if (
            valid_duration < MIN_VALID_DURATION_S
            or valid_count < MIN_VALID_FRACTION * np.count_nonzero(eligible)
        ):
            return FormantEstimate(
                "측정 불가",
                "유효한 공명 구간이 부족합니다 (최소 0.5초, 후보 구간의 절반 이상).",
                f0_hz=f0,
                valid_duration_s=valid_duration,
            )
        return FormantEstimate(
            "추정",
            f0_hz=f0,
            f1_hz=float(np.median(frames.f1_hz[valid])),
            f2_hz=float(np.median(frames.f2_hz[valid])),
            valid_duration_s=valid_duration,
        )


def _boundary_pitch(
    audio: np.ndarray, sample_rate: int, pitch: PitchResult, voiced: np.ndarray, coarse_f0: float
) -> float:
    """Resolve the pYIN pitch bin adjacent to the 350 Hz decision boundary.

    pYIN uses 0.1-semitone bins (~2 Hz here). For a stable voiced region near
    the boundary, interpolate the spectral peak around its pYIN F0. Report
    that estimate to 0.1 Hz. The decision threshold itself remains 350 Hz.
    """
    bin_width = MAX_F0_HZ * (2 ** (0.1 / 12) - 1)
    if abs(coarse_f0 - MAX_F0_HZ) > bin_width:
        return coarse_f0

    nearby = np.flatnonzero(voiced & (np.abs(pitch.f0_hz - coarse_f0) <= 5))
    runs = np.split(nearby, np.flatnonzero(np.diff(nearby) > 1) + 1)
    longest = max(runs, key=len)
    if longest.size * pitch.hop_s < MIN_VALID_DURATION_S:
        return coarse_f0
    start = round(longest[0] * pitch.hop_s * sample_rate)
    stop = round((longest[-1] + 1) * pitch.hop_s * sample_rate)
    segment = audio[start : min(stop, start + 5 * sample_rate)]
    if segment.size < sample_rate * MIN_VALID_DURATION_S:
        return coarse_f0

    # Zero-padding samples the response between FFT bins; it does not add
    # information. A parabolic fit around a local peak gives fractional Hz.
    fft_size = 1 << int(np.ceil(np.log2(8 * segment.size)))
    spectrum = np.abs(np.fft.rfft(segment * np.hanning(segment.size), n=fft_size))
    frequencies = np.fft.rfftfreq(fft_size, 1 / sample_rate)
    candidates = np.flatnonzero(np.abs(frequencies - coarse_f0) <= bin_width)
    if candidates.size < 3:
        return coarse_f0
    peak = int(candidates[np.argmax(spectrum[candidates])])
    if peak == candidates[0] or peak == candidates[-1] or np.any(spectrum[peak - 1 : peak + 2] <= 0):
        return coarse_f0
    left, center, right = np.log(spectrum[peak - 1 : peak + 2])
    curvature = left - 2 * center + right
    if curvature >= 0:
        return coarse_f0
    offset = 0.5 * (left - right) / curvature
    return round(float((peak + offset) * sample_rate / fft_size), 1)
