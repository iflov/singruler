from __future__ import annotations

import io
import math
import unittest
import wave

import numpy as np

from worker_audio.config import ANALYZER_VERSION
from worker_audio.processor import analyze_audio_bytes, dynamic_range_st
from worker_audio.rules import apply_rules


SAMPLE_RATE = 16_000
DURATION_S = 3.0


def wav_bytes(samples: np.ndarray) -> bytes:
    pcm = np.clip(samples, -1.0, 1.0)
    pcm16 = (pcm * 32767).astype("<i2")
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(SAMPLE_RATE)
        wav.writeframes(pcm16.tobytes())
    return buffer.getvalue()


class ProcessorTest(unittest.TestCase):
    def test_rejects_audio_longer_than_configured_limit_before_analysis(self) -> None:
        samples = np.zeros(int(SAMPLE_RATE * DURATION_S), dtype=np.float32)

        with self.assertRaisesRegex(ValueError, "Audio duration exceeds 1 seconds"):
            analyze_audio_bytes(wav_bytes(samples), max_duration_s=1.0)

    def test_sine_wave_has_duration_and_voiced_ratio_near_one(self) -> None:
        t = np.arange(int(SAMPLE_RATE * DURATION_S)) / SAMPLE_RATE
        samples = 0.5 * np.sin(2 * math.pi * 440 * t)

        metrics = analyze_audio_bytes(wav_bytes(samples))

        self.assertAlmostEqual(metrics.duration_s, DURATION_S, places=2)
        self.assertGreaterEqual(metrics.voiced_ratio, 0.98)
        self.assertLessEqual(metrics.voiced_ratio, 1.0)
        self.assertIsNotNone(metrics.pitch_stability_cents)
        self.assertLessEqual(metrics.pitch_stability_cents or 0.0, 5.0)
        self.assertIsNotNone(metrics.f0_min_hz)
        self.assertIsNotNone(metrics.f0_max_hz)
        self.assertLessEqual(dynamic_range_st(metrics.f0_min_hz, metrics.f0_max_hz) or 0.0, 1.0)
        self.assertIsNotNone(metrics.longest_sustain_s)
        self.assertGreaterEqual(metrics.voiced_frame_count, 1)
        self.assertEqual(metrics.analyzer_version, ANALYZER_VERSION)
        self.assertIsInstance(apply_rules(metrics), list)

    def test_silence_has_duration_and_zero_voiced_ratio(self) -> None:
        samples = np.zeros(int(SAMPLE_RATE * DURATION_S), dtype=np.float32)

        metrics = analyze_audio_bytes(wav_bytes(samples))

        self.assertAlmostEqual(metrics.duration_s, DURATION_S, places=2)
        self.assertEqual(metrics.voiced_ratio, 0.0)
        self.assertIsNone(metrics.pitch_stability_cents)
        self.assertIsNone(metrics.f0_min_hz)
        self.assertIsNone(metrics.f0_max_hz)
        self.assertIsNone(metrics.longest_sustain_s)
        self.assertEqual(metrics.voiced_frame_count, 0)
        self.assertEqual(metrics.analyzer_version, ANALYZER_VERSION)


if __name__ == "__main__":
    unittest.main()


def test_libsndfile_formats_keep_original_analysis_without_ffmpeg(monkeypatch):
    import soundfile as sf

    # A supported WAV or FLAC must work even with no FFmpeg on PATH.
    monkeypatch.setenv("PATH", "")
    t = np.arange(int(SAMPLE_RATE * DURATION_S)) / SAMPLE_RATE
    samples = 0.5 * np.sin(2 * math.pi * 440 * t)
    wav = wav_bytes(samples)
    pcm, sample_rate = sf.read(io.BytesIO(wav), dtype="int16")
    flac = io.BytesIO()
    sf.write(flac, pcm, sample_rate, format="FLAC", subtype="PCM_16")

    assert analyze_audio_bytes(flac.getvalue()) == analyze_audio_bytes(wav)
