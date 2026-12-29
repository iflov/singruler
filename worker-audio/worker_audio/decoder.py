"""Bounded FFmpeg fallback for formats libsndfile cannot open."""
from __future__ import annotations

import math
import os
import selectors
import subprocess
import tempfile
import time

import numpy as np

from .errors import AudioInputError


DECODE_SAMPLE_RATE = 48_000
DECODE_TIMEOUT_S = 30.0
_PCM_DTYPE = np.dtype("<f4")


def decode_audio_bytes(audio_bytes: bytes, max_duration_s: float) -> tuple[np.ndarray, int]:
    if not audio_bytes:
        raise AudioInputError("audio_unreadable", "Audio input is empty")
    if not math.isfinite(max_duration_s) or max_duration_s < 0:
        raise ValueError("Maximum audio duration must be finite and nonnegative")
    max_bytes = math.floor(max_duration_s * DECODE_SAMPLE_RATE) * _PCM_DTYPE.itemsize

    # fd: seeks within the inherited temporary file (including M4A with moov
    # after mdat). It cannot open a pathname or URL supplied by the upload.
    command = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-xerror",
        "-max_alloc", "67108864", "-err_detect", "explode",
        "-protocol_whitelist", "fd",
        "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,aac,matroska,webm",
        "-codec_whitelist", "aac,opus", "-threads", "1", "-i", "fd:",
        "-map", "0:a:0", "-vn", "-sn", "-dn", "-filter_threads", "1",
        "-ac", "1", "-ar", str(DECODE_SAMPLE_RATE),
        "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1",
    ]
    with tempfile.TemporaryFile() as source:
        source.write(audio_bytes)
        source.seek(0)
        try:
            process = subprocess.Popen(
                command, stdin=source, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            )
        except FileNotFoundError as error:
            raise ValueError("Cannot decode audio: FFmpeg is not installed") from error
        with process:
            try:
                pcm = _read_bounded_pcm(process, max_bytes, max_duration_s)
            finally:
                # Reap on every exit, including a duration violation or timeout.
                if process.poll() is None:
                    process.kill()
                process.wait()

    if process.returncode < 0:
        raise ValueError(f"FFmpeg exited with signal {-process.returncode}")
    if process.returncode != 0 or not pcm or len(pcm) % _PCM_DTYPE.itemsize:
        raise AudioInputError(
            "audio_unreadable", "Cannot decode audio: invalid input or no supported audio track",
        )
    return np.frombuffer(pcm, dtype=_PCM_DTYPE).reshape(-1, 1), DECODE_SAMPLE_RATE


def _read_bounded_pcm(
    process: subprocess.Popen[bytes], max_bytes: int, max_duration_s: float,
) -> bytearray:
    assert process.stdout is not None
    output = bytearray()
    deadline = time.monotonic() + DECODE_TIMEOUT_S
    with selectors.DefaultSelector() as selector:
        selector.register(process.stdout, selectors.EVENT_READ)
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not selector.select(remaining):
                raise ValueError(f"Audio decoding timed out after {DECODE_TIMEOUT_S:g} seconds")
            # Read at most one byte past the limit. Do not trust container
            # duration or FFmpeg timestamps to decide how much PCM to retain.
            chunk = os.read(process.stdout.fileno(), min(65536, max_bytes - len(output) + 1))
            if not chunk:
                break
            output.extend(chunk)
            if len(output) > max_bytes:
                raise AudioInputError(
                    "audio_too_long", f"Audio duration exceeds {max_duration_s:g} seconds",
                )
    try:
        process.wait(timeout=max(0.0, deadline - time.monotonic()))
    except subprocess.TimeoutExpired as error:
        raise ValueError(f"Audio decoding timed out after {DECODE_TIMEOUT_S:g} seconds") from error
    return output
