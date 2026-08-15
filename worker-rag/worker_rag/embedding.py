from __future__ import annotations

import hashlib
import math
import re
from typing import Protocol

from .config import EMBEDDING_DIM, EMBEDDING_MODEL, WorkerConfig

TOKEN_PATTERN = re.compile(r"[0-9A-Za-z가-힣_]+")
TAG_TOKEN_WEIGHT = 12.0


class EmbeddingPort(Protocol):
    def embed(self, texts: list[str]) -> list[list[float]]:
        """Return one embedding per input text."""


class FakeEmbedding:
    def __init__(self, dim: int = EMBEDDING_DIM) -> None:
        self.dim = dim
        self.calls: list[list[str]] = []

    def embed(self, texts: list[str]) -> list[list[float]]:
        self.calls.append(list(texts))
        return [_hash_embedding(text, self.dim) for text in texts]


class OpenAIEmbedding:
    def __init__(
        self,
        *,
        api_key: str | None,
        model: str = EMBEDDING_MODEL,
        expected_dim: int = EMBEDDING_DIM,
    ) -> None:
        from openai import OpenAI

        self.client = OpenAI(api_key=api_key)
        self.model = model
        self.expected_dim = expected_dim

    def embed(self, texts: list[str]) -> list[list[float]]:
        response = self.client.embeddings.create(
            encoding_format="float",
            input=texts,
            model=self.model,
        )
        embeddings = [list(item.embedding) for item in response.data]
        for embedding in embeddings:
            ensure_embedding_dim(embedding, self.expected_dim)
        return embeddings


def build_embedding_port(config: WorkerConfig) -> EmbeddingPort:
    if config.fake_providers:
        return FakeEmbedding(config.embedding_dim)
    return OpenAIEmbedding(
        api_key=config.openai_api_key,
        expected_dim=config.embedding_dim,
        model=config.embedding_model,
    )


def ensure_embedding_dim(embedding: list[float], expected_dim: int) -> None:
    if len(embedding) != expected_dim:
        raise ValueError(f"Embedding dimension {len(embedding)} did not match {expected_dim}")


def _hash_embedding(text: str, dim: int) -> list[float]:
    vector = [0.0] * dim
    for token in TOKEN_PATTERN.findall(text.lower()):
        digest = hashlib.sha256(token.encode("utf-8")).digest()
        bucket = int.from_bytes(digest[:4], byteorder="big") % dim
        sign = 1.0 if digest[4] & 1 == 0 else -1.0
        weight = TAG_TOKEN_WEIGHT if "_" in token else 1.0
        vector[bucket] += sign * weight

    norm = math.sqrt(sum(value * value for value in vector))
    if norm == 0:
        return vector
    return [value / norm for value in vector]
