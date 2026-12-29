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
    """
Rules:
1. A chunk is evidence for a weakness flag only if its content is about that same flag tag. A practice chunk about another flag is not evidence, even if it was retrieved. A general guide on reading results is not evidence for practice advice by itself.
2. Give advice only for flags that have evidence. For a flag without evidence, say in one sentence that there is no supporting practice material, and give no advice for it. If no flag has evidence, return an empty body and an empty cited_chunk_ids.
3. For every practice chunk you use, include its stop or safety condition (pain, hoarseness, dizziness, tightness) in the body.
4. Put chunk ids only in cited_chunk_ids. Never write chunk ids, reference numbers, flag tags or metric names in the body.
5. Write plain, polite Korean for a singer. Say the measured value and the threshold with the right unit: pitch_stability_cents is 센트, dynamic_range_st is 반음, longest_sustain_s is 초.
6. Keep the body short: for each flag, one sentence on the result and up to three practice steps."""
)
# Appended to every grounded answer: the model may drop a safety note.
SAFETY_NOTE = "목이 아프거나 쉰 느낌, 어지러움이 있으면 바로 멈추고 쉬세요."


class KbIndexIncompleteError(RuntimeError):
    """Some KB chunks have no vector of the current embedding model."""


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

    def count_chunks_missing_vector(self) -> int:
        """Count KB chunks that search cannot see with the current embedding model."""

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
        return resolved_store.replace_feedback(
            session_id,
            body="이번 분석 기준에서 표시할 약점이 없습니다.",
            chunk_ids=[],
            flags_hash=flags_hash,
            model=config.generation_model,
            status="no_evidence",
        )

    if not force:
        cached = resolved_store.find_cached_grounded_feedback(session_id, flags_hash)
        if cached is not None:
            return cached

    # Storing a result replaces the previous feedback. While a reindex is pending,
    # "nothing found" says nothing about the KB, so fail and let the job retry.
    missing = resolved_store.count_chunks_missing_vector()
    if missing:
        raise KbIndexIncompleteError(
            f"{missing} KB chunks have no {config.embedding_model!r} vector; reindex the KB"
        )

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
    if not valid_chunk_ids or not generated.body.strip():
        return resolved_store.store_no_evidence(
            session_id,
            flags_hash=flags_hash,
            model=config.generation_model,
        )

    return resolved_store.replace_feedback(
        session_id,
        body=f"{generated.body.rstrip()}\n\n{SAFETY_NOTE}",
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

