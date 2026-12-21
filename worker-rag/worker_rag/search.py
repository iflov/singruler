from __future__ import annotations

import math
from dataclasses import replace
from typing import Protocol, Sequence

from .config import WorkerConfig
from .models import ScoredChunk, SearchResult


class CandidateStore(Protocol):
    def vector_candidates(self, embedding: list[float], limit: int) -> list[ScoredChunk]:
        """Return candidates ranked by vector distance."""

    def trgm_candidates(self, query_text: str, limit: int) -> list[ScoredChunk]:
        """Return candidates ranked by trigram similarity."""


def hybrid_search(
    store: CandidateStore,
    config: WorkerConfig,
    *,
    query_text: str,
    query_embedding: list[float],
) -> SearchResult:
    vector_candidates = store.vector_candidates(query_embedding, config.retrieve_k)
    trigram_candidates = store.trgm_candidates(query_text, config.retrieve_k)
    ranked = rank_hybrid(
        vector_candidates,
        trigram_candidates,
        rrf_k=config.rrf_k,
        top_k=config.top_k,
    )
    # A non-finite similarity must not reach the caller's threshold check:
    # `NaN < threshold` is False, which would pass the no-evidence gate.
    vector_scores = [
        candidate.vector_similarity
        for candidate in vector_candidates
        if candidate.vector_similarity is not None and math.isfinite(candidate.vector_similarity)
    ]
    return SearchResult(
        chunks=ranked,
        max_cosine_similarity=max(vector_scores, default=0.0),
    )


def rank_hybrid(
    vector_candidates: Sequence[ScoredChunk],
    trigram_candidates: Sequence[ScoredChunk],
    *,
    rrf_k: int,
    top_k: int,
) -> list[ScoredChunk]:
    scores = _rrf(
        [
            [candidate.chunk.id for candidate in vector_candidates],
            [candidate.chunk.id for candidate in trigram_candidates],
        ],
        k=rrf_k,
    )
    merged: dict[str, ScoredChunk] = {}
    for candidate in [*vector_candidates, *trigram_candidates]:
        existing = merged.get(candidate.chunk.id)
        if existing is None:
            merged[candidate.chunk.id] = candidate
            continue
        merged[candidate.chunk.id] = replace(
            existing,
            trigram_similarity=candidate.trigram_similarity
            if candidate.trigram_similarity is not None
            else existing.trigram_similarity,
            vector_similarity=candidate.vector_similarity
            if candidate.vector_similarity is not None
            else existing.vector_similarity,
        )

    ranked = [
        replace(candidate, score=scores.get(chunk_id, 0.0))
        for chunk_id, candidate in merged.items()
        if chunk_id in scores
    ]
    return sorted(
        ranked,
        key=lambda candidate: (
            -candidate.score,
            -(candidate.vector_similarity if candidate.vector_similarity is not None else -1.0),
            candidate.chunk.source_path,
            candidate.chunk.chunk_index,
        ),
    )[:top_k]


def _rrf(rank_lists: Sequence[Sequence[str]], *, k: int) -> dict[str, float]:
    scores: dict[str, float] = {}
    for rank_list in rank_lists:
        for rank, chunk_id in enumerate(rank_list, start=1):
            scores[chunk_id] = scores.get(chunk_id, 0.0) + 1.0 / (k + rank)
    return scores


def cosine_similarity_from_pgvector_distance(distance: float) -> float:
    return 1.0 - distance

