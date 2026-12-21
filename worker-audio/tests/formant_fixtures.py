"""Synthetic /a/ with known resonances, independent of the LPC estimator."""
from __future__ import annotations

import numpy as np
from scipy import signal


SAMPLE_RATE = 16_000
A_FORMANTS_HZ = (750, 1200, 2600, 3500)
A_BANDWIDTHS_HZ = (80, 90, 120, 150)
TEST_PITCHES_HZ = (110, 150, 200, 260, 330, 350)


def synthetic_a(
    f0_hz: float,
    *,
    seed: int = 42,
    duration_s: float = 2.0,
    vibrato_cents: float = 20.0,
    snr_db: float = 30.0,
) -> np.ndarray:
    """Excite four damped resonators with a jittered pulse train at 48 kHz."""
    rng = np.random.default_rng(seed)
    source_rate = 48_000
    t = np.arange(round(duration_s * source_rate)) / source_rate
    vibrato = vibrato_cents * np.sin(2 * np.pi * 5 * t + rng.uniform(0, 2 * np.pi))
    jitter = rng.normal(0, 3, t.size)
    instantaneous_f0 = f0_hz * np.exp2((vibrato + jitter) / 1200)
    cycles = np.cumsum(instantaneous_f0 / source_rate)
    pulses = np.diff(np.floor(cycles), prepend=0)

    # Glottal spectral tilt followed by lip radiation.
    pole = 0.985
    source = signal.lfilter([1], [1, -2 * pole, pole**2], pulses)
    source = np.diff(source, prepend=0)
    vowel = source
    for frequency, bandwidth in zip(A_FORMANTS_HZ, A_BANDWIDTHS_HZ):
        radius = np.exp(-np.pi * bandwidth / source_rate)
        angle = 2 * np.pi * frequency / source_rate
        coefficients = [1, -2 * radius * np.cos(angle), radius**2]
        vowel = signal.lfilter([sum(coefficients)], coefficients, vowel)

    vowel *= 0.5 / np.max(np.abs(vowel))
    noise_rms = np.sqrt(np.mean(vowel**2)) * 10 ** (-snr_db / 20)
    noisy = vowel + rng.normal(0, noise_rms, vowel.size)
    return signal.resample_poly(noisy, 1, source_rate // SAMPLE_RATE).astype(np.float32)
