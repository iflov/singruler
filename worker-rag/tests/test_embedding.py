from __future__ import annotations

import math

import pytest

from worker_rag.embedding import FakeEmbedding


def cosine(left: list[float], right: list[float]) -> float:
    return sum(left_value * right_value for left_value, right_value in zip(left, right, strict=True))


def test_fake_embedding_is_deterministic_and_normalized() -> None:
    embedding = FakeEmbedding(dim=128)

    first = embedding.embed(["unstable_pitch warning"])[0]
    second = embedding.embed(["unstable_pitch warning"])[0]

    assert first == second
    assert math.sqrt(sum(value * value for value in first)) == pytest.approx(1.0)


def test_fake_embedding_shared_weakness_tag_crosses_similarity_gate() -> None:
    embedding = FakeEmbedding()
    query, related, unrelated = embedding.embed(
        [
            "unstable_pitch severity=warning pitch_stability_cents",
            "unstable_pitch 피치 안정성 연습과 pitch_stability_cents 추세 비교",
            "short_sustain 롱톤 호흡 유지 longest_sustain_s",
        ]
    )

    assert cosine(query, related) >= 0.30
    assert cosine(query, unrelated) < 0.30


@pytest.mark.parametrize("text", ["---", "***", "   ", "", "…※"])
def test_token_less_text_never_produces_a_zero_vector(text: str) -> None:
    # A zero vector makes pgvector's cosine distance NaN, and `NaN < threshold`
    # is False, which would let the no-evidence gate pass.
    vector = FakeEmbedding(dim=128).embed([text])[0]

    assert math.sqrt(sum(value * value for value in vector)) == pytest.approx(1.0)
    assert FakeEmbedding(dim=128).embed([text])[0] == vector
