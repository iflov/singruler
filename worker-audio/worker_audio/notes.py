"""Splits a pitch track into sung notes and measures how each one is held.

Adjacent 16 ms frames differ by a few cents even when the pitch swings by a whole
tone within a second, so frame-to-frame change cannot show a slow wobble. These
metrics look at the shape of each note instead.

ponytail: a slow swing and a short melody can have the same shape. Notes shorter than
about 0.3 s can be read as one swinging note, and a 1.2-3 Hz swing is read as separate
short notes. ADR-004 lists how often this gives a wrong warning.
"""
from __future__ import annotations

from collections import deque

import numpy as np

# Averages out one vibrato cycle at 5 Hz and above.
SMOOTHING_S = 0.208
# A gap this short is a tracking dropout or a consonant, not a new breath.
MAX_GAP_S = 0.048
# A larger step between neighbouring frames is a new note or an octave error.
MAX_FRAME_STEP_CENTS = 200.0
# A move from one note to the next: at least this far, and at most this long. A
# 1 Hz swing takes about 0.3 s for the same part of its move.
NOTE_CHANGE_CENTS = 60.0
NOTE_CHANGE_S = 0.24
# A slower move is still a note change when both pitches are held longer than the move
# takes. A sine-shaped swing stays near its turning points for about 0.7 of that time.
LEVEL_SHARE_OF_MOVE = 0.1
# A melody slows down on each note on the way up or down. A glide or a swing does not.
# Smoothing leaves no level part in a note of 0.35 s, so compare with the speed around it.
SLOWDOWN_RATIO = 0.6
# SMOOTHING_S leaves about a fifth of a 6 Hz vibrato, enough to slow a swing down once
# per cycle. Average the speed again, and drop slow places closer together than notes.
SPEED_SMOOTHING_S = 0.112
MIN_NOTE_SPACING_S = 0.25
# Below this speed, differences are noise in the pitch track.
SPEED_FLOOR_CENTS_PER_S = 100.0
# Notes shorter than this do not show whether the pitch is held.
MIN_JUDGED_NOTE_S = 0.5
# A held note may move this far in total, about a semitone each way.
HELD_BAND_CENTS = 220.0

# Shorter pieces are slides and tracking errors, not a sung pitch.
MIN_PITCHED_NOTE_S = 0.15
# Leaves out short scoops, falls and octave errors at either end of the pitch.
MELODY_WIDTH_PERCENTILES = (10, 90)
# A note this close to a straight line is one held pitch, even when it sinks. Two or more
# notes read as one are a staircase, and leave it further. Picked on synthetic singing.
MAX_STRAIGHT_NOTE_CENTS = 25.0

_NOTE_EDGE_FRAMES = 3


def split_notes(f0_hz: np.ndarray, voiced: np.ndarray, hop_s: float) -> list[np.ndarray]:
    """Return the smoothed pitch of each note, in cents."""
    window = max(1, round(SMOOTHING_S / hop_s))
    notes: list[np.ndarray] = []
    for run in _voiced_runs(f0_hz, voiced, hop_s):
        edges = [0, *_note_changes(_smooth_inside(run, window), hop_s), len(run)]
        for index, (start, end) in enumerate(zip(edges, edges[1:])):
            # Leave out the slide between two notes.
            start += _NOTE_EDGE_FRAMES if index > 0 else 0
            end -= _NOTE_EDGE_FRAMES if index < len(edges) - 2 else 0
            if end > start:
                notes.append(_smooth(run[start:end], window))
    return notes


def pitch_stability_cents(notes: list[np.ndarray], hop_s: float) -> float | None:
    """Median wobble of the notes, weighted by length. None when no note is long enough.

    The wobble of a note is the standard deviation around its own straight trend, so a
    glide or a slowly sinking note does not count as wobble.
    """
    judged = [note for note in notes if len(note) * hop_s >= MIN_JUDGED_NOTE_S]
    if not judged:
        return None
    wobble = np.asarray([_wobble_cents(note) for note in judged])
    lengths = np.asarray([len(note) for note in judged])
    order = np.argsort(wobble)
    middle = np.searchsorted(np.cumsum(lengths[order]), lengths.sum() / 2)
    return float(wobble[order][middle])


def melody_width_st(notes: list[np.ndarray], hop_s: float) -> float | None:
    """How far the smoothed pitch moves over the recording, in semitones. None without a note.

    The notes are joined, so it matters little how a legato melody was split. A straight
    note counts at its mean pitch: a held note that sinks is not a melody.
    """
    pitched = [note for note in notes if len(note) * hop_s >= MIN_PITCHED_NOTE_S]
    if not pitched:
        return None
    curve = np.concatenate([_level_if_straight(note) for note in pitched])
    return float(np.ptp(np.percentile(curve, MELODY_WIDTH_PERCENTILES))) / 100.0


def longest_held_frames(notes: list[np.ndarray]) -> int:
    """Longest stretch of one note that stays inside HELD_BAND_CENTS."""
    return max((_held_frames(note) for note in notes), default=0)


def _voiced_runs(f0_hz: np.ndarray, voiced: np.ndarray, hop_s: float) -> list[np.ndarray]:
    frames = np.flatnonzero(voiced)
    if frames.size == 0:
        return []
    cents = 1200.0 * np.log2(np.asarray(f0_hz, dtype=np.float64)[frames])
    new_run = (np.diff(frames) - 1 > round(MAX_GAP_S / hop_s)) | (
        np.abs(np.diff(cents)) > MAX_FRAME_STEP_CENTS
    )
    breaks = np.flatnonzero(new_run) + 1
    return [
        np.interp(np.arange(at[0], at[-1] + 1), at, values)
        for at, values in zip(np.split(frames, breaks), np.split(cents, breaks))
    ]


def _smooth(values: np.ndarray, window: int) -> np.ndarray:
    """Centred moving average whose window shrinks evenly towards both ends."""
    index = np.arange(len(values))
    half = np.minimum(np.minimum(index, len(values) - 1 - index), window // 2)
    total = np.concatenate([[0.0], np.cumsum(values)])
    return (total[index + half + 1] - total[index - half]) / (2 * half + 1)


def _smooth_inside(values: np.ndarray, window: int) -> np.ndarray:
    """Moving average that repeats the first and last full window, not raw vibrato, at the ends."""
    half = window // 2
    if len(values) <= 2 * half:
        return np.full(len(values), float(np.mean(values)))
    smooth = _smooth(values, window)
    smooth[:half] = smooth[half]
    smooth[len(values) - half :] = smooth[len(values) - half - 1]
    return smooth


def _note_changes(cents: np.ndarray, hop_s: float) -> list[int]:
    """Frames in the middle of a quick move from one pitch to another."""
    changes: list[int] = []
    points = _resting_points(cents, hop_s)
    for start, end in zip(points, points[1:]):
        move = cents[end] - cents[start]
        if abs(move) < NOTE_CHANGE_CENTS:
            continue
        progress = (cents[start : end + 1] - cents[start]) / move
        frames = int(np.argmax(progress >= 0.9) - np.argmax(progress >= 0.1))
        band = LEVEL_SHARE_OF_MOVE * abs(move)
        held = min(_level_frames(cents, start, band), _level_frames(cents, end, band))
        if frames * hop_s <= NOTE_CHANGE_S or held >= frames:
            changes.append(start + int(np.argmax(progress >= 0.5)))
    return changes


def _level_frames(cents: np.ndarray, at: int, band: float) -> int:
    """Length of the stretch around a frame that stays within band cents of it."""
    away = np.flatnonzero(np.abs(cents - cents[at]) > band)
    after = int(np.searchsorted(away, at))
    first = int(away[after - 1]) + 1 if after > 0 else 0
    last = int(away[after]) if after < len(away) else len(cents)
    return last - first


def _resting_points(cents: np.ndarray, hop_s: float) -> list[int]:
    """Both ends, the turning points, and each place between them where the move slows down."""
    turns = _turning_points(cents, NOTE_CHANGE_CENTS)
    if len(cents) < 2:
        return turns
    window = max(1, round(SPEED_SMOOTHING_S / hop_s))
    speed = np.abs(np.gradient(_smooth_inside(cents, window))) / hop_s
    speed = np.log(speed + SPEED_FLOOR_CENTS_PER_S)
    drop = -np.log(SLOWDOWN_RATIO)
    slow: list[int] = []
    for start, end in zip(turns, turns[1:]):
        part = speed[start : end + 1]
        extremes = _turning_points(part, drop)
        for before, middle, after in zip(extremes, extremes[1:], extremes[2:]):
            if min(part[before], part[after]) - part[middle] >= drop:
                slow.append(start + middle)
    gaps = np.diff([-np.inf, *slow, np.inf]) * hop_s >= MIN_NOTE_SPACING_S
    apart = [at for at, left, right in zip(slow, gaps, gaps[1:]) if left and right]
    return sorted({*turns, *apart})


def _turning_points(values: np.ndarray, min_change: float) -> list[int]:
    """Peaks and valleys at least min_change apart, with both ends."""
    points = [0]
    high = low = 0
    direction = 0
    for index in range(1, len(values)):
        if values[index] > values[high]:
            high = index
        if values[index] < values[low]:
            low = index
        fell = values[high] - values[index] >= min_change
        rose = values[index] - values[low] >= min_change
        if fell and direction >= 0:
            points.append(high)
            direction, high, low = -1, index, index
        elif rose and direction <= 0:
            points.append(low)
            direction, high, low = 1, index, index
    if direction != 0:
        points.append(high if direction > 0 else low)
    points.append(len(values) - 1)
    return sorted(set(points))


def _wobble_cents(note: np.ndarray) -> float:
    return float(np.std(_without_trend(note)))


def _level_if_straight(note: np.ndarray) -> np.ndarray:
    level = _without_trend(note)
    return level + np.mean(note) if np.std(level) < MAX_STRAIGHT_NOTE_CENTS else note


def _without_trend(note: np.ndarray) -> np.ndarray:
    frames = np.arange(len(note))
    return note - np.polyval(np.polyfit(frames, note, 1), frames)


def _held_frames(note: np.ndarray) -> int:
    highs: deque[int] = deque()
    lows: deque[int] = deque()
    start = longest = 0
    for index, value in enumerate(note):
        while highs and note[highs[-1]] <= value:
            highs.pop()
        while lows and note[lows[-1]] >= value:
            lows.pop()
        highs.append(index)
        lows.append(index)
        while note[highs[0]] - note[lows[0]] > HELD_BAND_CENTS:
            start += 1
            if highs[0] < start:
                highs.popleft()
            if lows[0] < start:
                lows.popleft()
        longest = max(longest, index - start + 1)
    return longest
