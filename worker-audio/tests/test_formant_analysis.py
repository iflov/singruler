from __future__ import annotations

import json

import numpy as np
import pytest

from formant_fixtures import A_FORMANTS_HZ, SAMPLE_RATE, TEST_PITCHES_HZ, synthetic_a
from worker_audio.formant_analysis import FormantAnalyzer


@pytest.mark.parametrize("seed", [42, 0, 43])
@pytest.mark.parametrize("f0_hz", TEST_PITCHES_HZ)
def test_measurement_estimates_synthetic_a_through_public_analyzer(f0_hz: float, seed: int) -> None:
    estimate = FormantAnalyzer().analyze(synthetic_a(f0_hz, seed=seed), SAMPLE_RATE)
    assert estimate.status == "추정", estimate
    assert estimate.reason is None
    assert estimate.f0_hz is not None
    assert estimate.f0_hz == pytest.approx(f0_hz, abs=2)
    assert estimate.f1_hz is not None and estimate.f2_hz is not None
    errors = 100 * (np.array([estimate.f1_hz, estimate.f2_hz]) / A_FORMANTS_HZ[:2] - 1)
    print(
        f"seed={seed:2d} F0={f0_hz:3.0f} (estimated {estimate.f0_hz:.2f}) "
        f"F1={estimate.f1_hz:.2f} Hz ({errors[0]:+.2f}%) "
        f"F2={estimate.f2_hz:.2f} Hz ({errors[1]:+.2f}%) "
        f"valid={estimate.valid_duration_s:.2f}s"
    )
    assert estimate.f1_hz == pytest.approx(A_FORMANTS_HZ[0], rel=0.10)
    assert estimate.f2_hz == pytest.approx(A_FORMANTS_HZ[1], rel=0.10)
    assert json.loads(estimate.to_json())["status"] == "추정"


@pytest.mark.parametrize("f0_hz", [350.1, 351, 360, 440])
def test_above_350_hz_returns_unavailable(f0_hz: float) -> None:
    estimate = FormantAnalyzer().analyze(synthetic_a(f0_hz), SAMPLE_RATE)
    assert estimate.status == "측정 불가", estimate
    assert estimate.reason and "350 Hz" in estimate.reason
    assert estimate.f0_hz is not None and estimate.f0_hz > 350
    assert estimate.f1_hz is None and estimate.f2_hz is None


@pytest.mark.parametrize(
    ("samples", "reason"),
    [
        (np.zeros(2 * SAMPLE_RATE, dtype=np.float32), "무음"),
        (np.random.default_rng(42).normal(0, 0.05, 2 * SAMPLE_RATE), "유효"),
        (synthetic_a(200, duration_s=0.2), "짧"),
        (np.concatenate([synthetic_a(200, duration_s=0.1), np.zeros(SAMPLE_RATE)]), "유효"),
    ],
    ids=["silence", "white-noise", "too-short", "too-little-voiced-audio"],
)
def test_unreliable_inputs_have_reason_and_no_formants(samples: np.ndarray, reason: str) -> None:
    estimate = FormantAnalyzer().analyze(samples, SAMPLE_RATE)
    assert estimate.status == "측정 불가", estimate
    assert estimate.reason and reason in estimate.reason
    payload = json.loads(estimate.to_json())
    assert payload["f1_hz"] is None and payload["f2_hz"] is None
    assert payload["reason"] == estimate.reason


def test_silence_around_a_vowel_does_not_pollute_its_formants() -> None:
    silence = np.zeros(SAMPLE_RATE)
    samples = np.concatenate([silence, synthetic_a(200), silence])
    estimate = FormantAnalyzer().analyze(samples, SAMPLE_RATE)
    assert estimate.status == "추정", estimate
    assert estimate.f1_hz == pytest.approx(A_FORMANTS_HZ[0], rel=0.10)
    assert estimate.f2_hz == pytest.approx(A_FORMANTS_HZ[1], rel=0.10)
    assert 1.5 <= estimate.valid_duration_s <= 2.1


@pytest.mark.parametrize("f0_hz", [110, 200, 350])
def test_single_tone_noise_cannot_supply_a_formant_pair(f0_hz: float) -> None:
    times_s = np.arange(2 * SAMPLE_RATE) / SAMPLE_RATE
    tone = 0.5 * np.sin(2 * np.pi * f0_hz * times_s)
    estimate = FormantAnalyzer().analyze(tone, SAMPLE_RATE)
    assert estimate.status == "측정 불가", estimate
    assert estimate.reason and "유효" in estimate.reason
    assert estimate.f1_hz is None and estimate.f2_hz is None
