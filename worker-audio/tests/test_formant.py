from __future__ import annotations

import numpy as np
import pytest

from formant_fixtures import A_FORMANTS_HZ, SAMPLE_RATE, TEST_PITCHES_HZ, synthetic_a
from worker_audio.formant import LpcFormantExtractor


@pytest.mark.parametrize("f0_hz", TEST_PITCHES_HZ)
def test_lpc_estimates_known_synthetic_a_resonances(f0_hz: float) -> None:
    frames = LpcFormantExtractor().extract(synthetic_a(f0_hz), SAMPLE_RATE)
    valid = np.isfinite(frames.f1_hz) & np.isfinite(frames.f2_hz)
    assert valid.any()
    f1, f2 = np.median(frames.f1_hz[valid]), np.median(frames.f2_hz[valid])
    errors = 100 * (np.array([f1, f2]) / A_FORMANTS_HZ[:2] - 1)
    print(f"F0={f0_hz:3.0f} F1={f1:.2f} Hz ({errors[0]:+.2f}%) F2={f2:.2f} Hz ({errors[1]:+.2f}%)")
    assert f1 == pytest.approx(A_FORMANTS_HZ[0], rel=0.10)
    assert f2 == pytest.approx(A_FORMANTS_HZ[1], rel=0.10)
