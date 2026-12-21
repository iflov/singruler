from __future__ import annotations

import pytest

from worker_rag.config import EMBEDDING_DIM, GENERATION_MODEL, WorkerConfig
from worker_rag.models import Chunk, ScoredChunk
from worker_rag.search import (
    _rrf,
    cosine_similarity_from_pgvector_distance,
    hybrid_search,
    rank_hybrid,
)


def search_config() -> WorkerConfig:
    return WorkerConfig(
        block_ms=1,
        consumer="test",
        embedding_dim=EMBEDDING_DIM,
        embedding_model="text-embedding-3-large",
        fake_providers=True,
        generation_model=GENERATION_MODEL,
        group="group",
        kb_dir="kb",
        openai_api_key=None,
        pg_dsn="postgresql://example",
        redis_url="redis://example",
        retrieve_k=6,
        rrf_k=60,
        similarity_threshold=0.30,
        stream="feedback:jobs",
        top_k=4,
        vertex_location="us-central1",
        vertex_project="project",
        worker_once=True,
    )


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



def test_hybrid_search_ignores_non_finite_vector_similarity() -> None:
    # pgvector's cosine distance against a zero-norm embedding is NaN; letting it
    # reach max_cosine_similarity would defeat the caller's threshold check.
    class Store:
        def vector_candidates(self, _embedding: list[float], _limit: int) -> list[ScoredChunk]:
            return [
                ScoredChunk(chunk("a"), vector_similarity=float("nan")),
                ScoredChunk(chunk("b"), vector_similarity=0.12),
            ]

        def trgm_candidates(self, _query_text: str, _limit: int) -> list[ScoredChunk]:
            return []

    result = hybrid_search(
        Store(),
        search_config(),
        query_embedding=[0.0, 0.0],
        query_text="q",
    )

    assert result.max_cosine_similarity == pytest.approx(0.12)
