from __future__ import annotations

import hashlib
import json
from typing import Protocol

from .config import WorkerConfig
from .db import PostgresRagStore
from .embedding import EmbeddingPort, build_embedding_port, ensure_embedding_dim
from .generation import GenerationPort, build_generation_port
from .models import FeedbackResult, JobOwnershipError, ScoredChunk, WeaknessFlag
from .search import CandidateStore, hybrid_search

SYSTEM_PROMPT = (
    "You are SingRuler's Korean vocal-coach feedback writer. "
    "Use only retrieved KB chunks as evidence. "
    "If the evidence is insufficient, return cited_chunk_ids as an empty list."
)


class FeedbackStore(CandidateStore, Protocol):
    def assert_session_owned(self, session_id: str, user_id: str) -> None:
        """Raise when the queued user does not own the session."""

    def read_weakness_flags(self, session_id: str) -> list[WeaknessFlag]:
        """Read session weakness flags."""

    def find_cached_grounded_feedback(
        self,
        session_id: str,
        flags_hash: str,
    ) -> FeedbackResult | None:
        """Return cached grounded feedback for identical flags."""

    def replace_feedback(
        self,
        session_id: str,
        *,
        body: str,
        chunk_ids: list[str],
        flags_hash: str,
        model: str,
        status: str,
    ) -> FeedbackResult:
        """Replace feedback and citations atomically."""

    def store_no_evidence(
        self,
        session_id: str,
        *,
        flags_hash: str,
        model: str,
    ) -> FeedbackResult:
        """Store the fixed no-evidence result."""


def generate_feedback(
    config: WorkerConfig,
    session_id: str,
    *,
    embedding_port: EmbeddingPort | None = None,
    force: bool = False,
    generation_port: GenerationPort | None = None,
    store: FeedbackStore | None = None,
    user_id: str,
) -> FeedbackResult:
    resolved_store = store or PostgresRagStore(config)
    resolved_store.assert_session_owned(session_id, user_id)
    flags = resolved_store.read_weakness_flags(session_id)
    flags_hash = hash_flags(flags)

    if not flags:
        return resolved_store.store_no_evidence(
            session_id,
            flags_hash=flags_hash,
            model=config.generation_model,
        )

    if not force:
        cached = resolved_store.find_cached_grounded_feedback(session_id, flags_hash)
        if cached is not None:
            return cached

    query_text = build_query_text(flags)
    resolved_embedding = embedding_port or build_embedding_port(config)
    embedding = resolved_embedding.embed([query_text])[0]
    ensure_embedding_dim(embedding, config.embedding_dim)
    search_result = hybrid_search(
        resolved_store,
        config,
        query_embedding=embedding,
        query_text=query_text,
    )

    # Written as `not (>=)` so a non-finite similarity falls to no-evidence
    # instead of passing the gate the way `NaN < threshold` would.
    if not search_result.max_cosine_similarity >= config.similarity_threshold:
        return resolved_store.store_no_evidence(
            session_id,
            flags_hash=flags_hash,
            model=config.generation_model,
        )

    resolved_generation = generation_port or build_generation_port(config)
    generated = resolved_generation.generate(
        context=[candidate.chunk for candidate in search_result.chunks],
        flags=flags,
        system_prompt=SYSTEM_PROMPT,
    )
    valid_chunk_ids = _valid_cited_chunk_ids(generated.cited_chunk_ids, search_result.chunks)
    if not valid_chunk_ids:
        return resolved_store.store_no_evidence(
            session_id,
            flags_hash=flags_hash,
            model=config.generation_model,
        )

    return resolved_store.replace_feedback(
        session_id,
        body=generated.body,
        chunk_ids=valid_chunk_ids,
        flags_hash=flags_hash,
        model=config.generation_model,
        status="grounded",
    )


def build_query_text(flags: list[WeaknessFlag]) -> str:
    parts: list[str] = []
    for flag in sorted(flags, key=lambda item: (item.tag, item.severity)):
        evidence = json.dumps(flag.evidence, ensure_ascii=False, sort_keys=True)
        parts.append(f"{flag.tag} severity={flag.severity} evidence={evidence}")
    return "\n".join(parts)


def hash_flags(flags: list[WeaknessFlag]) -> str:
    payload = [
        {"severity": flag.severity, "tag": flag.tag}
        for flag in sorted(flags, key=lambda item: (item.tag, item.severity))
    ]
    encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def _valid_cited_chunk_ids(cited_chunk_ids: list[str], retrieved: list[ScoredChunk]) -> list[str]:
    cited = set(cited_chunk_ids)
    return [candidate.chunk.id for candidate in retrieved if candidate.chunk.id in cited]

