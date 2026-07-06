from __future__ import annotations

import pytest

from worker_rag.models import Chunk, ScoredChunk
from worker_rag.search import _rrf, cosine_similarity_from_pgvector_distance, rank_hybrid


def chunk(chunk_id: str, index: int = 0) -> Chunk:
    return Chunk(
        chunk_index=index,
        content=f"content {chunk_id}",
        doc_id="doc",
        doc_title="Doc",
        id=chunk_id,
        source_path="doc.md",
    )


def test_rrf_prefers_chunks_that_rank_in_both_lists() -> None:
    scores = _rrf([["a", "b"], ["b", "c"]], k=60)

    assert scores["b"] > scores["a"]
    assert scores["b"] > scores["c"]


def test_rank_hybrid_merges_vector_and_trigram_candidates() -> None:
    ranked = rank_hybrid(
        [
            ScoredChunk(chunk("a"), vector_similarity=0.7),
            ScoredChunk(chunk("b"), vector_similarity=0.6),
        ],
        [
            ScoredChunk(chunk("b"), trigram_similarity=0.9),
            ScoredChunk(chunk("c"), trigram_similarity=0.8),
        ],
        rrf_k=60,
        top_k=3,
    )

    assert [candidate.chunk.id for candidate in ranked] == ["b", "a", "c"]
    assert ranked[0].vector_similarity == 0.6
    assert ranked[0].trigram_similarity == 0.9


def test_cosine_similarity_from_pgvector_distance_boundary() -> None:
    assert cosine_similarity_from_pgvector_distance(0.70) == pytest.approx(0.30)

