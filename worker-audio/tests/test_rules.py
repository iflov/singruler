from __future__ import annotations

import pytest

from worker_audio.config import ANALYZER_VERSION
from worker_audio.processor import AudioMetrics
from worker_audio.rules import (
    WEAKNESS_RULES_VERSION,
    WeaknessFlag,
    apply_rules,
)


def make_metrics(**overrides: object) -> AudioMetrics:
    values = {
        "duration_s": 3.0,
        "voiced_ratio": 0.95,
        "pitch_stability_cents": 30.0,
        "f0_min_hz": 220.0,
        "f0_max_hz": 440.0,
        "longest_sustain_s": 2.0,
        "voiced_frame_count": 120,
        "analyzer_version": ANALYZER_VERSION,
        "melody_width_st": 12.0,
    }
    values.update(overrides)
    return AudioMetrics(**values)


def by_tag(flags: list[WeaknessFlag]) -> dict[str, WeaknessFlag]:
    return {flag.tag: flag for flag in flags}


def test_too_few_voiced_frames_returns_empty() -> None:
    assert apply_rules(make_metrics(voiced_frame_count=5)) == []


def test_stable_pitch_has_no_unstable_pitch_flag() -> None:
    assert "unstable_pitch" not in by_tag(apply_rules(make_metrics(pitch_stability_cents=30.0)))


def test_unstable_pitch_warning() -> None:
    flags = by_tag(apply_rules(make_metrics(pitch_stability_cents=60.0)))

    assert flags["unstable_pitch"].severity == "warning"
    assert flags["unstable_pitch"].evidence == {
        "metric": "pitch_stability_cents",
        "observed": 60.0,
        "threshold": 50.0,
        "comparator": ">",
        "analyzer_version": ANALYZER_VERSION,
    }


def test_unstable_pitch_critical_replaces_warning() -> None:
    flags = apply_rules(make_metrics(pitch_stability_cents=200.0))

    assert [flag for flag in flags if flag.tag == "unstable_pitch"][0].severity == "critical"
    assert len([flag for flag in flags if flag.tag == "unstable_pitch"]) == 1


def test_wide_range_has_no_narrow_range_flag() -> None:
    assert "narrow_range" not in by_tag(apply_rules(make_metrics(f0_min_hz=220.0, f0_max_hz=440.0)))


def test_narrow_range_warning() -> None:
    flags = by_tag(apply_rules(make_metrics(f0_min_hz=220.0, f0_max_hz=262.0)))

    assert flags["narrow_range"].severity == "warning"
    assert flags["narrow_range"].evidence["metric"] == "dynamic_range_st"
    assert flags["narrow_range"].evidence["threshold"] == 4.0
    assert flags["narrow_range"].evidence["comparator"] == "<"
    assert isinstance(flags["narrow_range"].evidence["observed"], float)


@pytest.mark.parametrize(
    ("range_st", "flagged"),
    [(0.0, False), (1.49, False), (1.51, True), (3.99, True), (4.01, False)],
)
def test_narrow_range_needs_a_melody(range_st: float, flagged: bool) -> None:
    flags = by_tag(apply_rules(make_metrics(f0_min_hz=220.0, f0_max_hz=220.0 * 2 ** (range_st / 12))))

    assert ("narrow_range" in flags) is flagged


@pytest.mark.parametrize(
    ("width_st", "flagged"),
    [(None, False), (0.0, False), (1.49, False), (1.5, True), (3.0, True)],
)
def test_narrow_range_needs_a_moving_pitch(width_st: float | None, flagged: bool) -> None:
    flags = by_tag(apply_rules(make_metrics(f0_max_hz=262.0, melody_width_st=width_st)))

    assert ("narrow_range" in flags) is flagged


@pytest.mark.parametrize(
    ("range_st", "width_st", "flagged"),
    [
        (4.0 - 1e-14, 3.0, False),
        (4.0 - 1e-6, 3.0, True),
        (1.5 - 1e-14, 1.5 - 1e-14, True),
        (1.5 - 1e-6, 3.0, False),
        (3.0, 1.5 - 1e-6, False),
    ],
)
def test_narrow_range_limits_ignore_rounding_errors(
    monkeypatch: pytest.MonkeyPatch, range_st: float, width_st: float, flagged: bool
) -> None:
    monkeypatch.setattr("worker_audio.rules.dynamic_range_st", lambda low, high: range_st)

    assert ("narrow_range" in by_tag(apply_rules(make_metrics(melody_width_st=width_st)))) is flagged


def test_none_f0_skips_narrow_range() -> None:
    assert "narrow_range" not in by_tag(apply_rules(make_metrics(f0_min_hz=None)))


def test_long_sustain_has_no_short_sustain_flag() -> None:
    assert "short_sustain" not in by_tag(apply_rules(make_metrics(longest_sustain_s=2.0)))


def test_short_sustain_warning() -> None:
    flags = by_tag(apply_rules(make_metrics(longest_sustain_s=0.8)))

    assert flags["short_sustain"].severity == "warning"


def test_short_sustain_critical_replaces_warning() -> None:
    flags = apply_rules(make_metrics(longest_sustain_s=0.4))

    assert [flag for flag in flags if flag.tag == "short_sustain"][0].severity == "critical"
    assert len([flag for flag in flags if flag.tag == "short_sustain"]) == 1


def test_none_sustain_skips_short_sustain() -> None:
    assert "short_sustain" not in by_tag(apply_rules(make_metrics(longest_sustain_s=None)))


def test_evidence_has_required_keys() -> None:
    flags = apply_rules(make_metrics(pitch_stability_cents=60.0))

    assert set(flags[0].evidence) >= {
        "metric",
        "observed",
        "threshold",
        "comparator",
        "analyzer_version",
    }


def test_evidence_analyzer_version_matches_const() -> None:
    flags = apply_rules(make_metrics(pitch_stability_cents=60.0))

    assert WEAKNESS_RULES_VERSION == ANALYZER_VERSION
    assert flags[0].evidence["analyzer_version"] == WEAKNESS_RULES_VERSION


def test_multiple_flags_on_degraded_metrics() -> None:
    flags = by_tag(
        apply_rules(
            make_metrics(
                longest_sustain_s=0.8,
                pitch_stability_cents=60.0,
            ),
        ),
    )

    assert flags["unstable_pitch"].severity == "warning"
    assert flags["short_sustain"].severity == "warning"
