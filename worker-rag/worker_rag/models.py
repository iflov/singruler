from __future__ import annotations

from dataclasses import dataclass


class JobOwnershipError(PermissionError):
    """Raised when an internal feedback job fails owner validation."""


class PermanentJobError(ValueError):
    """A failure that waiting cannot fix, so the job goes to the DLQ without a retry."""

    def __init__(self, message: str, *, reason: str) -> None:
        super().__init__(message)
        self.reason = reason


@dataclass(frozen=True)
class WeaknessFlag:
    tag: str
    severity: str
    evidence: dict[str, object]


@dataclass(frozen=True)
class Chunk:
    id: str
    doc_id: str
    doc_title: str
    source_path: str
    chunk_index: int
    content: str
    content_hash: str | None = None
    embedding_model: str | None = None


@dataclass(frozen=True)
class ScoredChunk:
    chunk: Chunk
    score: float = 0.0
    vector_similarity: float | None = None
    trigram_similarity: float | None = None


@dataclass(frozen=True)
class SearchResult:
    chunks: list[ScoredChunk]
    max_cosine_similarity: float


@dataclass(frozen=True)
class GenerationResult:
    body: str
    cited_chunk_ids: list[str]


@dataclass(frozen=True)
class FeedbackResult:
    id: str | None
    session_id: str
    body: str
    model: str
    status: str
    flags_hash: str
    cited_chunk_ids: list[str]
    created_at: str | None = None


@dataclass(frozen=True)
class ReindexReport:
    documents_seen: int
    documents_changed: int
    chunks_seen: int
    chunks_embedded: int
    documents_deleted: int

