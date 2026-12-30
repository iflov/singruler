"""Held-note metrics on synthetic singing, through the real analyzer (ADR-004)."""
from __future__ import annotations

import io

import numpy as np
import pytest
import soundfile as sf

from worker_audio.notes import melody_width_st, pitch_stability_cents, split_notes
from worker_audio.processor import AudioMetrics, analyze_audio_bytes
from worker_audio.rules import apply_rules

SAMPLE_RATE = 16_000


def seconds(duration_s: float) -> np.ndarray:
    return np.arange(int(SAMPLE_RATE * duration_s)) / SAMPLE_RATE


def wave(rate_hz: float, extent_cents: float, duration_s: float) -> np.ndarray:
    return extent_cents * np.sin(2 * np.pi * rate_hz * seconds(duration_s))


def melody(semitones: list[int], note_s: float, slide_s: float = 0.08) -> np.ndarray:
    """Legato notes: each one slides from the previous pitch, with no gap between them."""
    slide = int(SAMPLE_RATE * slide_s)
    notes = []
    previous = semitones[0]
    for semitone in semitones:
        note = np.full(int(SAMPLE_RATE * note_s), semitone * 100.0)
        note[:slide] = np.linspace(previous * 100.0, semitone * 100.0, slide)
        notes.append(note)
        previous = semitone
    return np.concatenate(notes)


def sing(
    cents: np.ndarray,
    base_hz: float = 220.0,
    harmonics: int = 7,
    silences_s: tuple[tuple[float, float], ...] = (),
) -> AudioMetrics:
    phase = 2 * np.pi * np.cumsum(base_hz * 2 ** (cents / 1200)) / SAMPLE_RATE
    voice = 0.3 * sum(np.sin(k * phase) / k for k in range(1, harmonics + 1))
    for start_s, end_s in silences_s:
        voice[int(start_s * SAMPLE_RATE) : int(end_s * SAMPLE_RATE)] = 0.0
    buffer = io.BytesIO()
    sf.write(buffer, voice, SAMPLE_RATE, format="WAV", subtype="PCM_16")
    return analyze_audio_bytes(buffer.getvalue())


def tags(metrics: AudioMetrics) -> set[str]:
    return {flag.tag for flag in apply_rules(metrics)}


@pytest.mark.parametrize(
    "cents",
    [
        wave(1.0, 100.0, 5.0),
        wave(0.5, 100.0, 6.0),
        wave(1.0, 100.0, 5.0) + wave(6.0, 50.0, 5.0),
    ],
    ids=["1hz", "0.5hz", "1hz_with_vibrato"],
)
def test_slow_wobble_on_a_held_note_is_unstable(cents: np.ndarray) -> None:
    metrics = sing(cents)

    assert metrics.pitch_stability_cents is not None
    assert 50.0 < metrics.pitch_stability_cents < 90.0
    assert metrics.longest_sustain_s is not None
    assert metrics.longest_sustain_s >= 3.5
    assert "unstable_pitch" in tags(metrics)
    assert "short_sustain" not in tags(metrics)


@pytest.mark.parametrize("rate_hz", [5.0, 6.0, 7.0])
@pytest.mark.parametrize("extent_cents", [50.0, 120.0])
def test_regular_vibrato_is_a_stable_held_note(rate_hz: float, extent_cents: float) -> None:
    metrics = sing(wave(rate_hz, extent_cents, 5.0))

    assert metrics.pitch_stability_cents is not None
    assert metrics.pitch_stability_cents <= 20.0
    assert metrics.longest_sustain_s is not None
    assert metrics.longest_sustain_s >= 4.5
    assert "unstable_pitch" not in tags(metrics)


@pytest.mark.parametrize(
    "cents",
    [
        np.zeros(3 * SAMPLE_RATE),
        wave(5.5, 50.0, 3.0),
        wave(5.5, 150.0, 3.0),
        wave(5.0, 150.0, 3.0),
        wave(4.0, 150.0, 3.0),
        wave(3.0, 150.0, 3.0),
        melody([0, 0, 0], 2.0) + np.repeat([0.0, 30.0, -30.0], 2 * SAMPLE_RATE),
        melody([0, 0, 0], 2.0) + wave(4.0, 150.0, 6.0),
        np.linspace(0.0, -200.0, 3 * SAMPLE_RATE),
        np.concatenate([np.linspace(-300.0, 0.0, 5600), np.zeros(42_400)]),
        np.concatenate([np.zeros(42_400), np.linspace(0.0, -300.0, 5600)]),
    ],
    ids=[
        "steady",
        "vibrato",
        "wide_vibrato",
        "wide_vibrato_5hz",
        "wide_vibrato_4hz",
        "wide_vibrato_3hz",
        "repeated_with_drift",
        "repeated_with_wide_vibrato",
        "sinking",
        "scooped_start",
        "falling_end",
    ],
)
def test_one_note_exercise_does_not_judge_the_range(cents: np.ndarray) -> None:
    assert "narrow_range" not in tags(sing(cents))


def test_sinking_note_with_a_break_or_repeats_does_not_judge_the_range() -> None:
    sinking = np.linspace(0.0, -200.0, 3 * SAMPLE_RATE)

    assert "narrow_range" not in tags(sing(sinking, silences_s=((1.4, 1.6),)))
    assert "narrow_range" not in tags(sing(np.tile(sinking, 3), silences_s=((2.9, 3.1), (5.9, 6.1))))


@pytest.mark.parametrize("semitones", [[0, 1, 2], [0, 2, 3], [2, 1, 0]], ids=str)
def test_small_one_way_melody_with_vibrato_is_narrow(semitones: list[int]) -> None:
    assert "narrow_range" in tags(sing(melody(semitones, 0.8) + wave(5.5, 100.0, 2.4)))


def test_exact_four_semitones_are_not_narrow() -> None:
    assert "narrow_range" not in tags(sing(melody([0, 2, 4, 2, 0], 0.6), base_hz=110.0))


@pytest.mark.parametrize(
    ("semitones", "narrow"),
    [([0, 2, 0, 2], True), ([0, 2, 3, 2, 0], True), ([0, 2, 4, 5, 7], False)],
    ids=["2_semitones", "3_semitones", "7_semitones"],
)
def test_melody_range_is_judged(semitones: list[int], narrow: bool) -> None:
    cents = melody(semitones, 0.6)

    assert ("narrow_range" in tags(sing(cents))) is narrow
    assert ("narrow_range" in tags(sing(cents + wave(5.5, 50.0, 0.6 * len(semitones))))) is narrow


@pytest.mark.parametrize("note_s", [0.6, 0.8, 1.0, 1.2])
def test_small_legato_melody_with_vibrato_is_narrow(note_s: float) -> None:
    cents = melody([0, 1, 2, 1, 0], note_s)

    assert "narrow_range" in tags(sing(cents + wave(5.5, 100.0, note_s * 5)))


@pytest.mark.parametrize("semitones", [[0, 1, 2, 1] * 4, [0, 2, 3, 2] * 4], ids=["2st", "3st"])
def test_small_fast_melody_is_narrow(semitones: list[int]) -> None:
    assert "narrow_range" in tags(sing(melody(semitones, 0.2, slide_s=0.05)))


def test_melody_width_joins_the_notes_and_levels_the_straight_ones() -> None:
    low, high = np.zeros(50), np.full(50, 300.0)
    sinking = np.linspace(0.0, -300.0, 100)

    assert melody_width_st([low, high], 0.016) == pytest.approx(3.0)
    assert melody_width_st([np.concatenate([low, high, low])], 0.016) == pytest.approx(3.0)
    assert melody_width_st([sinking], 0.016) == pytest.approx(0.0)
    assert melody_width_st([sinking, sinking], 0.016) == pytest.approx(0.0)
    assert melody_width_st([sinking, sinking + 300.0], 0.016) == pytest.approx(3.0)
    # Too short to be a sung pitch: 9 frames are 0.144 s, 10 frames are 0.16 s.
    assert melody_width_st([low, np.full(9, 300.0)], 0.016) == pytest.approx(0.0)
    assert melody_width_st([low, np.full(10, 300.0)], 0.016) == pytest.approx(3.0)
    assert melody_width_st([np.zeros(9)], 0.016) is None
    assert melody_width_st([], 0.016) is None


@pytest.mark.parametrize("duration_s", [1.0, 3.0])
def test_glide_is_neither_a_long_note_nor_unstable(duration_s: float) -> None:
    metrics = sing(1200.0 * seconds(duration_s) / duration_s)

    assert metrics.longest_sustain_s is not None
    assert metrics.longest_sustain_s < 1.0
    assert "unstable_pitch" not in tags(metrics)
    assert "short_sustain" in tags(metrics)


@pytest.mark.parametrize(
    ("semitones", "note_s"),
    [
        ([0, 2, 4, 5, 7, 9, 11, 12], 0.5),
        ([0, 1, 0, 1, 0, 1, 0, 1], 0.5),
        ([0, 2, 4, 2, 0, 2, 4, 2, 0], 0.35),
    ],
    ids=["major_scale", "semitones", "up_and_down"],
)
def test_legato_melody_is_measured_note_by_note(semitones: list[int], note_s: float) -> None:
    metrics = sing(melody(semitones, note_s))

    assert metrics.longest_sustain_s is not None
    assert note_s * 0.7 <= metrics.longest_sustain_s <= note_s * 1.3
    assert "unstable_pitch" not in tags(metrics)


@pytest.mark.parametrize("harmonics", [1, 7], ids=["sine", "voice"])
@pytest.mark.parametrize("slide_s", [0.06, 0.08, 0.1])
@pytest.mark.parametrize(
    "semitones",
    [[0, 2, 4, 2, 0, 2, 4, 2, 0], [0, 2, 4, 5, 7, 9, 11, 12]],
    ids=["up_and_down", "major_scale"],
)
def test_short_legato_notes_do_not_merge(
    semitones: list[int], slide_s: float, harmonics: int
) -> None:
    metrics = sing(melody(semitones, 0.35, slide_s), harmonics=harmonics)

    assert metrics.longest_sustain_s is not None
    assert 0.245 <= metrics.longest_sustain_s <= 0.455
    assert "unstable_pitch" not in tags(metrics)


@pytest.mark.parametrize(("note_s", "slide_s"), [(0.7, 0.25), (1.0, 0.25), (1.0, 0.4), (1.5, 0.3)])
def test_slow_slides_between_held_notes_are_not_wobble(note_s: float, slide_s: float) -> None:
    metrics = sing(melody([0, 2, 4, 2, 0, 5, 4, 2], note_s, slide_s))

    assert metrics.pitch_stability_cents is not None
    assert metrics.pitch_stability_cents <= 50.0
    assert metrics.longest_sustain_s is not None
    assert note_s * 0.6 <= metrics.longest_sustain_s <= note_s * 1.4


@pytest.mark.parametrize("rate_hz", [0.3, 0.5, 1.0])
@pytest.mark.parametrize("extent_cents", [100.0, 200.0])
def test_wide_slow_swing_is_not_read_as_held_notes(rate_hz: float, extent_cents: float) -> None:
    metrics = sing(wave(rate_hz, extent_cents, 8.0))

    assert "unstable_pitch" in tags(metrics)


def test_two_held_notes_with_vibrato_keep_their_own_length() -> None:
    metrics = sing(melody([0, 0, 0, 0, 4, 4, 4, 4], 0.5) + wave(6.0, 50.0, 4.0))

    assert metrics.pitch_stability_cents is not None
    assert metrics.pitch_stability_cents <= 20.0
    assert metrics.longest_sustain_s == pytest.approx(2.0, abs=0.2)


def test_stability_is_unknown_without_a_note_long_enough_to_judge() -> None:
    metrics = sing(melody([0, 4, 0, 4, 0, 4], 0.35))

    assert metrics.pitch_stability_cents is None
    assert metrics.longest_sustain_s is not None
    assert "unstable_pitch" not in tags(metrics)


HOP_S = 0.016


def split_track(cents: np.ndarray) -> list[np.ndarray]:
    """Notes of a pitch track given directly, so that the vibrato phase is exact."""
    return split_notes(220.0 * 2 ** (cents / 1200), np.ones(len(cents), dtype=bool), HOP_S)


def track_wave(rate_hz: float, extent_cents: float, phase: float, end_s: float) -> np.ndarray:
    return extent_cents * np.sin(2 * np.pi * (rate_hz * np.arange(0, end_s, HOP_S) + phase))


@pytest.mark.parametrize("rate_hz", [5.0, 6.0, 7.0])
@pytest.mark.parametrize("extent_cents", [50.0, 90.0, 120.0])
def test_vibrato_is_one_note_wherever_it_starts_and_ends(
    rate_hz: float, extent_cents: float
) -> None:
    for phase in np.arange(0, 1, 0.125):
        for end_s in (4.83, 4.9, 5.0):
            notes = split_track(track_wave(rate_hz, extent_cents, phase, end_s))
            assert len(notes) == 1, (phase, end_s)


@pytest.mark.parametrize("swing_hz", [0.5, 0.7, 1.0])
@pytest.mark.parametrize("extent_cents", [30.0, 50.0, 80.0])
def test_vibrato_does_not_hide_a_slow_swing(swing_hz: float, extent_cents: float) -> None:
    swing = track_wave(swing_hz, 100.0, 0.0, 5.0)
    for phase in [*np.arange(0, 1, 0.125), 0.15]:
        wobble = pitch_stability_cents(
            split_track(swing + track_wave(6.0, extent_cents, phase, 5.0)), HOP_S
        )
        assert wobble is not None and wobble > 50.0, phase


def test_swing_with_wide_vibrato_is_unstable_through_the_analyzer() -> None:
    metrics = sing(wave(0.7, 100.0, 5.0) + wave(6.0, 80.0, 5.0))

    assert metrics.pitch_stability_cents is not None
    assert "unstable_pitch" in tags(metrics)
    assert "short_sustain" not in tags(metrics)


@pytest.mark.parametrize("note_s", [0.35, 0.5])
@pytest.mark.parametrize(
    "semitones",
    [[0, 2, 4, 2, 0, 2, 4, 2, 0], [0, 2, 4, 5, 7, 9, 11, 12]],
    ids=["up_and_down", "major_scale"],
)
def test_legato_melody_has_as_many_notes_as_were_sung(
    semitones: list[int], note_s: float
) -> None:
    step = int(SAMPLE_RATE * HOP_S)

    assert len(split_track(melody(semitones, note_s)[::step])) == len(semitones)
