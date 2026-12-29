from __future__ import annotations

import io
import os
from pathlib import Path
import shutil
import struct
import sys
import wave

import numpy as np
import pytest

from worker_audio.processor import analyze_audio_bytes


FIXTURES = Path(__file__).parent / "fixtures"
FORMATS = [
    ("tone-stereo-44100.m4a", 44100, 2),
    ("tone-mono-48000.aac", 48000, 1),
    ("tone-stereo-48000.webm", 48000, 2),
    ("tone-apple-stereo-44100.aac", 44100, 2),
    ("tone-apple-stereo-44100.m4a", 44100, 2),
]
# Independently counted from the ADTS frame headers in fixtures/README.md.
ADTS_RAW_DATA_BLOCKS = {
    "tone-mono-48000.aac": 95,
    "tone-apple-stereo-44100.aac": 89,
}
pytestmark = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="FFmpeg not installed")


def wav_tone(sample_rate: int, channels: int) -> bytes:
    t = np.arange(2 * sample_rate) / sample_rate
    samples = (np.sin(2 * np.pi * 440 * t) * 4095).astype("<i2")
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(channels)
        wav.setsampwidth(2)
        wav.setframerate(sample_rate)
        wav.writeframes(np.repeat(samples, channels).tobytes())
    return buffer.getvalue()


@pytest.mark.parametrize("filename,sample_rate,channels", FORMATS)
def test_compressed_audio_matches_wav(filename, sample_rate, channels):
    expected = analyze_audio_bytes(wav_tone(sample_rate, channels))
    metrics = analyze_audio_bytes((FIXTURES / filename).read_bytes())

    if filename in ADTS_RAW_DATA_BLOCKS:
        encoded_duration_s = ADTS_RAW_DATA_BLOCKS[filename] * 1024 / sample_rate
        assert metrics.duration_s == pytest.approx(encoded_duration_s, abs=1 / sample_rate, rel=0)
        # AAC-LC fixtures from the FFmpeg and Apple encoders: priming up to
        # 2112 samples plus at most 1023 samples of final block padding.
        assert 0 <= metrics.duration_s - expected.duration_s <= (2112 + 1023) / sample_rate
    else:
        # M4A priming/padding and Opus packet boundaries can shift duration by a few frames.
        assert metrics.duration_s == pytest.approx(expected.duration_s, abs=0.06)
    assert metrics.f0_min_hz == pytest.approx(expected.f0_min_hz, rel=0.02)
    assert metrics.f0_max_hz == pytest.approx(expected.f0_max_hz, rel=0.02)
    assert metrics.voiced_ratio == pytest.approx(expected.voiced_ratio, abs=0.05)


@pytest.mark.parametrize("filename", [filename for filename, _, _ in FORMATS])
def test_compressed_audio_respects_duration_limit(filename):
    with pytest.raises(ValueError, match="Audio duration exceeds 1 seconds"):
        analyze_audio_bytes((FIXTURES / filename).read_bytes(), max_duration_s=1.0)


@pytest.mark.parametrize("filename", ADTS_RAW_DATA_BLOCKS)
def test_adts_padding_can_exceed_original_duration_limit(filename):
    with pytest.raises(ValueError, match="Audio duration exceeds 2 seconds"):
        analyze_audio_bytes((FIXTURES / filename).read_bytes(), max_duration_s=2.0)


def test_duration_limit_ignores_false_container_duration():
    data = (FIXTURES / "tone-stereo-48000.webm").read_bytes()
    # The EBML Duration element is an eight-byte double (milliseconds).
    marker = b"\x44\x89\x88"
    assert data.count(marker) == 1
    offset = data.index(marker) + len(marker)
    assert struct.unpack(">d", data[offset : offset + 8])[0] > 1000
    misleading = data[:offset] + struct.pack(">d", 1.0) + data[offset + 8 :]

    with pytest.raises(ValueError, match="Audio duration exceeds 1 seconds"):
        analyze_audio_bytes(misleading, max_duration_s=1.0)


@pytest.mark.parametrize(
    "data",
    [
        b"not audio",
        b"\x00" * 512,
        (FIXTURES / "no-audio.mp4").read_bytes(),
        (FIXTURES / "tone-stereo-44100.m4a").read_bytes()[:1000],
    ],
    ids=["unrecognised", "corrupt", "video-only", "truncated-m4a"],
)
def test_invalid_audio_is_rejected(data):
    with pytest.raises(ValueError, match="Cannot decode audio"):
        analyze_audio_bytes(data)


def test_empty_upload_is_rejected():
    with pytest.raises(ValueError, match="Audio input is empty"):
        analyze_audio_bytes(b"")


def test_external_file_reference_is_rejected(tmp_path):
    # concat would otherwise open a valid recording at the referenced path.
    other = tmp_path / "sentinel.wav"
    other.write_bytes(wav_tone(48000, 1))
    reference = f"ffconcat version 1.0\nfile '{other}'\n".encode()
    with pytest.raises(ValueError, match="Cannot decode audio"):
        analyze_audio_bytes(reference)


def test_external_url_reference_is_rejected():
    reference = b"#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nhttp://127.0.0.1:9/sentinel.aac\n#EXT-X-ENDLIST\n"
    with pytest.raises(ValueError, match="Cannot decode audio"):
        analyze_audio_bytes(reference)


def test_mov_external_track_is_rejected(tmp_path):
    # Replace the self-contained URL data reference in a real M4A with a
    # QuickTime alias record pointing to an otherwise valid external file.
    original = (FIXTURES / "tone-stereo-44100.m4a").read_bytes()
    external = tmp_path / "external.m4a"
    external.write_bytes(original)
    path = str(external).encode()
    padded_path = path + b"\0" * (len(path) % 2)
    alias = (
        b"alis" + b"\0" * 4 + b"\0" * 150
        + struct.pack(">HH", 2, len(path)) + padded_path
        + struct.pack(">hH", -1, 0)
    )
    entry = struct.pack(">I", len(alias) + 4) + alias
    data = bytearray(original)
    old_entry = b"\x00\x00\x00\x0curl \x00\x00\x00\x01"
    start = data.index(old_entry)
    increase = len(entry) - len(old_entry)
    for atom in (b"moov", b"trak", b"mdia", b"minf", b"dinf", b"dref"):
        offset = data.index(atom) - 4
        size = struct.unpack_from(">I", data, offset)[0]
        assert offset < start < offset + size
        struct.pack_into(">I", data, offset, size + increase)
    data[start : start + len(old_entry)] = entry

    with pytest.raises(ValueError, match="Cannot decode audio"):
        analyze_audio_bytes(bytes(data))


def fake_ffmpeg(tmp_path, monkeypatch, action):
    pid_file = tmp_path / "decoder.pid"
    executable = tmp_path / "ffmpeg"
    executable.write_text(
        f"#!{sys.executable}\n"
        "import os, time\n"
        f"with open({str(pid_file)!r}, 'w') as f: f.write(str(os.getpid()))\n"
        + action
    )
    executable.chmod(0o700)
    monkeypatch.setenv("PATH", str(tmp_path) + os.pathsep + os.environ["PATH"])
    return pid_file


def assert_process_reaped(pid_file):
    pid = int(pid_file.read_text())
    with pytest.raises(ProcessLookupError):
        os.kill(pid, 0)


def test_timeout_kills_and_reaps_decoder(tmp_path, monkeypatch):
    from worker_audio import decoder

    pid_file = fake_ffmpeg(tmp_path, monkeypatch, "time.sleep(60)\n")
    monkeypatch.setattr(decoder, "DECODE_TIMEOUT_S", 1.0)
    with pytest.raises(ValueError, match="Audio decoding timed out") as exc:
        analyze_audio_bytes(b"invalid audio")
    assert not hasattr(exc.value, "failure_reason")
    assert_process_reaped(pid_file)


def test_decoder_killed_by_signal_is_retryable(tmp_path, monkeypatch):
    fake_ffmpeg(tmp_path, monkeypatch, "os.kill(os.getpid(), 9)\n")
    with pytest.raises(ValueError, match="FFmpeg exited with signal 9") as exc:
        analyze_audio_bytes(b"invalid audio")
    assert not hasattr(exc.value, "failure_reason")


def test_output_limit_kills_decoder_before_eof(tmp_path, monkeypatch):
    pid_file = fake_ffmpeg(tmp_path, monkeypatch, "while True: os.write(1, b'\\0' * 65536)\n")
    with pytest.raises(ValueError, match="Audio duration exceeds 0.01 seconds"):
        analyze_audio_bytes((FIXTURES / "tone-stereo-44100.m4a").read_bytes(), max_duration_s=0.01)
    assert_process_reaped(pid_file)
