"""Classify invalid user audio separately from failures that may recover."""
from __future__ import annotations

from typing import Literal


AudioInputReason = Literal["audio_too_long", "audio_unreadable"]
FailureReason = Literal["audio_too_long", "audio_unreadable", "processing_failed"]


class AudioInputError(ValueError):
    def __init__(self, reason: AudioInputReason, message: str) -> None:
        super().__init__(message)
        self.failure_reason = reason
