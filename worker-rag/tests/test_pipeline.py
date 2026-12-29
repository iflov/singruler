from __future__ import annotations

import pytest

from worker_rag.config import EMBEDDING_DIM, GENERATION_MODEL, WorkerConfig
from worker_rag.embedding import FakeEmbedding
from worker_rag.generation import FakeGeneration
from worker_rag.models import Chunk, FeedbackResult, JobOwnershipError, ScoredChunk, WeaknessFlag
from worker_rag.pipeline import (
    SAFETY_NOTE,
    KbIndexIncompleteError,
    generate_feedback,
    hash_flags,
)


def config() -> WorkerConfig:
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


def test_mismatched_worker_job_user_is_rejected_before_reads_or_generation() -> None:
    store = MemoryFeedbackStore(
        vector_candidates=[candidate("chunk-a", vector_similarity=0.9)],
        trgm_candidates=[],
    )
    generation = FakeGeneration()

    with pytest.raises(JobOwnershipError):
        generate_feedback(
            config(),
            "session-id",
            embedding_port=FakeEmbedding(),
            generation_port=generation,
            store=store,
            user_id="wrong-user",
        )

    assert store.read_count == 0
    assert generation.calls == 0


def test_similarity_gate_skips_generation_and_stores_no_evidence() -> None:
    store = MemoryFeedbackStore(
        vector_candidates=[candidate("chunk-a", vector_similarity=0.29)],
        trgm_candidates=[],
    )
    generation = FakeGeneration()

    result = generate_feedback(
        config(),
        "session-id",
        embedding_port=FakeEmbedding(),
        generation_port=generation,
        store=store,
        user_id="user-id",
    )

    assert result.status == "no_evidence"
    assert result.cited_chunk_ids == []
    assert generation.calls == 0
    assert store.no_evidence_count == 1


@pytest.mark.parametrize("force", [False, True])
def test_incomplete_index_raises_and_leaves_stored_feedback_alone(force: bool) -> None:
    # One chunk is searchable, another still waits for a vector of this model.
    store = MemoryFeedbackStore(
        vector_candidates=[candidate("chunk-a", vector_similarity=0.9)],
        trgm_candidates=[],
    )
    store.chunks_missing_vector = 1
    generation = FakeGeneration()

    with pytest.raises(KbIndexIncompleteError):
        generate_feedback(
            config(),
            "session-id",
            embedding_port=FakeEmbedding(),
            force=force,
            generation_port=generation,
            store=store,
            user_id="user-id",
        )

    assert generation.calls == 0
    assert store.replace_count == 0


@pytest.mark.parametrize("force", [False, True])
def test_incomplete_index_does_not_block_a_session_without_flags(force: bool) -> None:
    # Nothing to search for, so waiting for the reindex would not change the result.
    store = MemoryFeedbackStore(vector_candidates=[], trgm_candidates=[])
    store.flags = []
    store.chunks_missing_vector = 1
    generation = FakeGeneration()

    result = generate_feedback(
        config(),
        "session-id",
        embedding_port=FakeEmbedding(),
        force=force,
        generation_port=generation,
        store=store,
        user_id="user-id",
    )

    assert result.status == "no_evidence"
    assert result.body == "이번 분석 기준에서 표시할 약점이 없습니다."
    assert result.cited_chunk_ids == []
    assert store.feedback_body == result.body
    assert generation.calls == 0


def test_incomplete_index_does_not_block_reusing_stored_feedback() -> None:
    store = MemoryFeedbackStore(vector_candidates=[], trgm_candidates=[])
    store.chunks_missing_vector = 1
    store.cached = FeedbackResult(
        body="cached",
        cited_chunk_ids=["a"],
        flags_hash=hash_flags(store.flags),
        id="cached-id",
        model=GENERATION_MODEL,
        session_id="session-id",
        status="grounded",
    )
    generation = FakeGeneration()

    result = generate_feedback(
        config(),
        "session-id",
        embedding_port=FakeEmbedding(),
        generation_port=generation,
        store=store,
        user_id="user-id",
    )

    assert result == store.cached
    assert generation.calls == 0
    assert store.replace_count == 0


def test_empty_kb_is_no_evidence_not_an_error() -> None:
    store = MemoryFeedbackStore(vector_candidates=[], trgm_candidates=[])

    result = generate_feedback(
        config(),
        "session-id",
        embedding_port=FakeEmbedding(),
        generation_port=FakeGeneration(),
        store=store,
        user_id="user-id",
    )

    assert result.status == "no_evidence"


def test_non_finite_similarity_falls_to_no_evidence_instead_of_passing_the_gate() -> None:
    # pgvector returns NaN for a zero-norm vector; `NaN < threshold` is False,
    # so a naive comparison would let the LLM run on unranked chunks.
    store = MemoryFeedbackStore(
        vector_candidates=[candidate("chunk-a", vector_similarity=float("nan"))],
        trgm_candidates=[],
    )
    generation = FakeGeneration()

    result = generate_feedback(
        config(),
        "session-id",
        embedding_port=FakeEmbedding(),
        generation_port=generation,
        store=store,
        user_id="user-id",
    )

    assert result.status == "no_evidence"
    assert generation.calls == 0
    assert store.no_evidence_count == 1


def test_citation_gate_downgrades_hallucinated_chunk_ids() -> None:
    store = MemoryFeedbackStore(
        vector_candidates=[candidate("retrieved", vector_similarity=0.9)],
        trgm_candidates=[],
    )
    generation = FakeGeneration(cited_chunk_ids=["not-retrieved"], body="hallucinated")

    result = generate_feedback(
        config(),
        "session-id",
        embedding_port=FakeEmbedding(),
        generation_port=generation,
        store=store,
        user_id="user-id",
    )

    assert result.status == "no_evidence"
    assert store.feedback_body != "hallucinated"
    assert generation.calls == 1


@pytest.mark.parametrize(
    ("cited", "body"),
    [
        # Gemma sometimes writes advice from an unrelated document while citing nothing.
        ([], "ungrounded advice"),
        (["retrieved"], "  "),
    ],
)
def test_answers_without_citations_or_text_become_no_evidence(cited: list[str], body: str) -> None:
    store = MemoryFeedbackStore(
        vector_candidates=[candidate("retrieved", vector_similarity=0.9)],
        trgm_candidates=[],
    )

    result = generate_feedback(
        config(),
        "session-id",
        embedding_port=FakeEmbedding(),
        generation_port=FakeGeneration(cited_chunk_ids=cited, body=body),
        store=store,
        user_id="user-id",
    )

    assert result.status == "no_evidence"
    assert store.no_evidence_count == 1
    assert "ungrounded advice" not in (store.feedback_body or "")


def test_valid_citations_are_intersected_and_stored_grounded() -> None:
    store = MemoryFeedbackStore(
        vector_candidates=[
            candidate("a", vector_similarity=0.91),
            candidate("b", vector_similarity=0.88),
        ],
        trgm_candidates=[],
    )
    generation = FakeGeneration(cited_chunk_ids=["b", "outside"])

    result = generate_feedback(
        config(),
        "session-id",
        embedding_port=FakeEmbedding(),
        generation_port=generation,
        store=store,
        user_id="user-id",
    )

    assert result.status == "grounded"
    assert result.cited_chunk_ids == ["b"]
    assert result.body.endswith(SAFETY_NOTE)
    assert store.replace_count == 1


def test_cached_feedback_reuses_existing_grounded_result_without_llm() -> None:
    store = MemoryFeedbackStore(
        vector_candidates=[candidate("a", vector_similarity=0.9)],
        trgm_candidates=[],
    )
    flags_hash = hash_flags(store.flags)
    store.cached = FeedbackResult(
        body="cached",
        cited_chunk_ids=["a"],
        flags_hash=flags_hash,
        id="cached-id",
        model=GENERATION_MODEL,
        session_id="session-id",
        status="grounded",
    )
    generation = FakeGeneration()

    cached = generate_feedback(
        config(),
        "session-id",
        embedding_port=FakeEmbedding(),
        generation_port=generation,
        store=store,
        user_id="user-id",
    )
    forced = generate_feedback(
        config(),
        "session-id",
        embedding_port=FakeEmbedding(),
        force=True,
        generation_port=generation,
        store=store,
        user_id="user-id",
    )

    assert cached.body == "cached"
    assert generation.calls == 1
    assert forced.status == "grounded"
    assert store.replace_count == 1


def candidate(chunk_id: str, *, vector_similarity: float) -> ScoredChunk:
    return ScoredChunk(
        chunk=Chunk(
            chunk_index=0,
            content=f"content {chunk_id}",
            doc_id="doc",
            doc_title="Doc",
            id=chunk_id,
            source_path="doc.md",
        ),
        vector_similarity=vector_similarity,
    )


class MemoryFeedbackStore:
    def __init__(
        self,
        *,
        vector_candidates: list[ScoredChunk],
        trgm_candidates: list[ScoredChunk],
    ) -> None:
        self.flags = [
            WeaknessFlag(
                evidence={"metric": "pitch_stability_cents", "observed": 70.0},
                severity="warning",
                tag="unstable_pitch",
            )
        ]
        self._vector_candidates = vector_candidates
        self._trgm_candidates = trgm_candidates
        self.cached: FeedbackResult | None = None
        self.chunks_missing_vector = 0
        self.feedback_body: str | None = None
        self.no_evidence_count = 0
        self.read_count = 0
        self.replace_count = 0

    def assert_session_owned(self, session_id: str, user_id: str) -> None:
        assert session_id == "session-id"
        if user_id != "user-id":
            raise JobOwnershipError("not owner")

    def read_weakness_flags(self, session_id: str) -> list[WeaknessFlag]:
        assert session_id == "session-id"
        self.read_count += 1
        return list(self.flags)

    def find_cached_grounded_feedback(
        self,
        session_id: str,
        flags_hash: str,
    ) -> FeedbackResult | None:
        assert session_id == "session-id"
        if self.cached is not None and self.cached.flags_hash == flags_hash:
            return self.cached
        return None

    def count_chunks_missing_vector(self) -> int:
        return self.chunks_missing_vector

    def vector_candidates(self, embedding: list[float], limit: int) -> list[ScoredChunk]:
        assert len(embedding) == EMBEDDING_DIM
        return self._vector_candidates[:limit]

    def trgm_candidates(self, query_text: str, limit: int) -> list[ScoredChunk]:
        assert "unstable_pitch" in query_text
        return self._trgm_candidates[:limit]

    def store_no_evidence(
        self,
        session_id: str,
        *,
        flags_hash: str,
        model: str,
    ) -> FeedbackResult:
        self.no_evidence_count += 1
        return self.replace_feedback(
            session_id,
            body="no evidence",
            chunk_ids=[],
            flags_hash=flags_hash,
            model=model,
            status="no_evidence",
        )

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
        self.replace_count += 1
        self.feedback_body = body
        return FeedbackResult(
            body=body,
            cited_chunk_ids=list(chunk_ids),
            flags_hash=flags_hash,
            id="feedback-id",
            model=model,
            session_id=session_id,
            status=status,
        )

