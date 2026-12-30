from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from .config import ANALYZER_VERSION, MIN_VOICED_FRAMES
from .processor import AudioMetrics, dynamic_range_st

WEAKNESS_RULES_VERSION = ANALYZER_VERSION

Severity = Literal["warning", "critical"]

THRESHOLD_UNSTABLE_PITCH_WARNING = 50.0
THRESHOLD_UNSTABLE_PITCH_CRITICAL = 150.0
THRESHOLD_NARROW_RANGE_ST = 4.0
# Both the range and the width of the smoothed pitch must reach this. A held or repeated note
# is an exercise, not a melody, so it says nothing about range. Wide vibrato alone spans 2
# semitones, like a small melody, but smoothing flattens it. A swing slower than about 2 Hz
# still looks like a melody (ADR-004).
MIN_MELODY_RANGE_ST = 1.5
# An exact 4-semitone range can come out as 3.9999999999999973.
RANGE_TOLERANCE_ST = 1e-9
THRESHOLD_SHORT_SUSTAIN_WARNING = 1.0
THRESHOLD_SHORT_SUSTAIN_CRITICAL = 0.5
MIN_RULE_VOICED_FRAMES = MIN_VOICED_FRAMES * 2


@dataclass(frozen=True)
class WeaknessFlag:
    tag: str
    severity: Severity
    evidence: dict[str, object]


def apply_rules(metrics: AudioMetrics) -> list[WeaknessFlag]:
    if metrics.voiced_frame_count < MIN_RULE_VOICED_FRAMES:
        return []

    flags: list[WeaknessFlag] = []
    _append_unstable_pitch(flags, metrics)
    _append_narrow_range(flags, metrics)
    _append_short_sustain(flags, metrics)
    return flags


def _append_unstable_pitch(flags: list[WeaknessFlag], metrics: AudioMetrics) -> None:
    observed = metrics.pitch_stability_cents
    if observed is None:
        return

    if observed > THRESHOLD_UNSTABLE_PITCH_CRITICAL:
        flags.append(
            WeaknessFlag(
                tag="unstable_pitch",
                severity="critical",
                evidence=_make_evidence(
                    "pitch_stability_cents",
                    observed,
                    THRESHOLD_UNSTABLE_PITCH_CRITICAL,
                    ">",
                ),
            ),
        )
    elif observed > THRESHOLD_UNSTABLE_PITCH_WARNING:
        flags.append(
            WeaknessFlag(
                tag="unstable_pitch",
                severity="warning",
                evidence=_make_evidence(
                    "pitch_stability_cents",
                    observed,
                    THRESHOLD_UNSTABLE_PITCH_WARNING,
                    ">",
                ),
            ),
        )


def _append_narrow_range(flags: list[WeaknessFlag], metrics: AudioMetrics) -> None:
    observed = dynamic_range_st(metrics.f0_min_hz, metrics.f0_max_hz)
    width = metrics.melody_width_st
    if observed is None or width is None:
        return
    if min(observed, width) < MIN_MELODY_RANGE_ST - RANGE_TOLERANCE_ST:
        return

    if observed < THRESHOLD_NARROW_RANGE_ST - RANGE_TOLERANCE_ST:
        flags.append(
            WeaknessFlag(
                tag="narrow_range",
                severity="warning",
                evidence=_make_evidence(
                    "dynamic_range_st",
                    observed,
                    THRESHOLD_NARROW_RANGE_ST,
                    "<",
                ),
            ),
        )


def _append_short_sustain(flags: list[WeaknessFlag], metrics: AudioMetrics) -> None:
    observed = metrics.longest_sustain_s
    if observed is None:
        return

    if observed < THRESHOLD_SHORT_SUSTAIN_CRITICAL:
        flags.append(
            WeaknessFlag(
                tag="short_sustain",
                severity="critical",
                evidence=_make_evidence(
                    "longest_sustain_s",
                    observed,
                    THRESHOLD_SHORT_SUSTAIN_CRITICAL,
                    "<",
                ),
            ),
        )
    elif observed < THRESHOLD_SHORT_SUSTAIN_WARNING:
        flags.append(
            WeaknessFlag(
                tag="short_sustain",
                severity="warning",
                evidence=_make_evidence(
                    "longest_sustain_s",
                    observed,
                    THRESHOLD_SHORT_SUSTAIN_WARNING,
                    "<",
                ),
            ),
        )


def _make_evidence(
    metric: str,
    observed: float,
    threshold: float,
    comparator: Literal[">", "<"],
) -> dict[str, object]:
    return {
        "metric": metric,
        "observed": observed,
        "threshold": threshold,
        "comparator": comparator,
        "analyzer_version": WEAKNESS_RULES_VERSION,
    }
