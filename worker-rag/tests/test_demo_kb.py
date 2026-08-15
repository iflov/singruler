from __future__ import annotations

from pathlib import Path

from worker_rag.embedding import FakeEmbedding
from worker_rag.reindex import _chunk_markdown, _read_markdown_documents

REPO_ROOT = Path(__file__).resolve().parents[2]


def test_demo_kb_covers_each_worker_weakness_tag() -> None:
    documents = _read_markdown_documents(REPO_ROOT / "kb")
    corpus = "\n".join(documents.values())

    assert 3 <= len(documents) <= 5
    assert all(content.startswith("# ") for content in documents.values())
    assert all(_chunk_markdown(content) for content in documents.values())
    for tag in ("unstable_pitch", "narrow_range", "short_sustain"):
        assert tag in corpus


def test_demo_kb_fake_search_crosses_gate_for_each_weakness() -> None:
    documents = _read_markdown_documents(REPO_ROOT / "kb")
    embedding = FakeEmbedding()
    document_paths = list(documents)
    document_vectors = embedding.embed([documents[path] for path in document_paths])
    cases = {
        "unstable_pitch severity=warning pitch_stability_cents": "pitch-stability.md",
        "narrow_range severity=warning dynamic_range_st": "range-expansion.md",
        "short_sustain severity=warning longest_sustain_s": "sustain-breath.md",
    }

    for query, expected_path in cases.items():
        query_vector = embedding.embed([query])[0]
        scores = {
            path: sum(
                query_value * document_value
                for query_value, document_value in zip(
                    query_vector,
                    document_vector,
                    strict=True,
                )
            )
            for path, document_vector in zip(document_paths, document_vectors, strict=True)
        }

        assert scores[expected_path] >= 0.30
        assert max(scores, key=scores.__getitem__) == expected_path
