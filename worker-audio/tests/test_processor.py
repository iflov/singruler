from __future__ import annotations

import io
import math
import unittest
import wave

import numpy as np

from worker_audio.processor import analyze_audio_bytes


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
    def test_sine_wave_has_duration_and_voiced_ratio_near_one(self) -> None:
        t = np.arange(int(SAMPLE_RATE * DURATION_S)) / SAMPLE_RATE
        samples = 0.5 * np.sin(2 * math.pi * 440 * t)

        metrics = analyze_audio_bytes(wav_bytes(samples))

        self.assertAlmostEqual(metrics.duration_s, DURATION_S, places=2)
        self.assertGreaterEqual(metrics.voiced_ratio, 0.98)
        self.assertLessEqual(metrics.voiced_ratio, 1.0)

    def test_silence_has_duration_and_zero_voiced_ratio(self) -> None:
        samples = np.zeros(int(SAMPLE_RATE * DURATION_S), dtype=np.float32)

        metrics = analyze_audio_bytes(wav_bytes(samples))

        self.assertAlmostEqual(metrics.duration_s, DURATION_S, places=2)
        self.assertEqual(metrics.voiced_ratio, 0.0)


if __name__ == "__main__":
    unittest.main()
