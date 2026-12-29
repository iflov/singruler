from __future__ import annotations

import hashlib
from pathlib import Path
import re
from typing import Protocol

from .config import WorkerConfig
from .db import ChunkWrite, DocumentRecord, PostgresRagStore
from .embedding import TOKEN_PATTERN, EmbeddingPort, build_embedding_port, ensure_embedding_dim
from .models import ReindexReport

CHUNK_TARGET_CHARS = 1600
CHUNK_OVERLAP_CHARS = 320


class ReindexStore(Protocol):
    def get_document_by_path(self, source_path: str) -> DocumentRecord | None:
        """Return indexed document metadata."""

    def get_chunk_hashes(self, doc_id: str, embedding_model: str) -> dict[int, str]:
        """Return hashes by index for chunks already embedded with this model."""

    def refresh_document_chunks(
        self,
        *,
        content_hash: str,
        chunk_count: int,
        chunks: list[ChunkWrite],
        source_path: str,
        title: str,
        type_: str = "technique",
    ) -> None:
        """Refresh a document and all changed chunks atomically."""

    def delete_documents_missing(self, source_paths: list[str]) -> int:
        """Delete indexed documents no longer present on disk."""


def run(
    config: WorkerConfig,
    *,
    embedding_port: EmbeddingPort | None = None,
    store: ReindexStore | None = None,
) -> ReindexReport:
    resolved_store = store or PostgresRagStore(config)
    resolved_embedding = embedding_port or build_embedding_port(config)
    documents = _read_markdown_documents(Path(config.kb_dir))
    changed_docs = 0
    chunks_seen = 0
    chunks_embedded = 0

    for source_path, content in documents.items():
        content_hash = _sha256(content)
        existing = resolved_store.get_document_by_path(source_path)
        previous_hashes = (
            resolved_store.get_chunk_hashes(existing.id, config.embedding_model)
            if existing is not None
            else {}
        )
        chunks = _chunk_markdown(content)
        # An unchanged document still needs new vectors after the embedding model
        # changes: search only reads chunks labelled with the current model.
        if (
            existing is not None
            and existing.content_hash == content_hash
            and len(previous_hashes) >= len(chunks)
        ):
            continue

        changed_docs += 1
        title = _extract_title(content, source_path)
        chunks_seen += len(chunks)
        chunk_writes: list[ChunkWrite] = []
        for index, chunk in enumerate(chunks):
            chunk_hash = _sha256(chunk)
            if previous_hashes.get(index) == chunk_hash:
                continue
            embedding = resolved_embedding.embed([chunk])[0]
            ensure_embedding_dim(embedding, config.embedding_dim)
            chunk_writes.append(
                ChunkWrite(
                chunk_index=index,
                content=chunk,
                content_hash=chunk_hash,
                embedding=embedding,
                embedding_model=config.embedding_model,
                )
            )
            chunks_embedded += 1
        resolved_store.refresh_document_chunks(
            chunk_count=len(chunks),
            chunks=chunk_writes,
            content_hash=content_hash,
            source_path=source_path,
            title=title,
            type_="technique",
        )

    deleted = resolved_store.delete_documents_missing(list(documents))
    return ReindexReport(
        chunks_embedded=chunks_embedded,
        chunks_seen=chunks_seen,
        documents_changed=changed_docs,
        documents_deleted=deleted,
        documents_seen=len(documents),
    )


def _read_markdown_documents(root: Path) -> dict[str, str]:
    if not root.exists():
        return {}
    documents: dict[str, str] = {}
    for path in sorted(root.rglob("*.md")):
        if not path.is_file():
            continue
        relative = path.relative_to(root).as_posix()
        documents[relative] = path.read_text(encoding="utf-8")
    return documents


def _chunk_markdown(content: str) -> list[str]:
    blocks = [block.strip() for block in re.split(r"\n(?=#{1,6}\s)|\n{2,}", content) if block.strip()]
    chunks: list[str] = []
    current = ""
    for block in blocks:
        next_value = f"{current}\n\n{block}".strip() if current else block
        if len(next_value) <= CHUNK_TARGET_CHARS:
            current = next_value
            continue
        if current:
            chunks.append(current)
        current = block
        while len(current) > CHUNK_TARGET_CHARS:
            chunks.append(current[:CHUNK_TARGET_CHARS].rstrip())
            current = current[CHUNK_TARGET_CHARS - CHUNK_OVERLAP_CHARS :].lstrip()
    if current:
        chunks.append(current)
    # A chunk with no token (a bare "---" rule, a symbol-only line) carries
    # nothing retrievable and only adds noise to the index.
    return [chunk for chunk in chunks if TOKEN_PATTERN.search(chunk) is not None]


def _extract_title(content: str, source_path: str) -> str:
    for line in content.splitlines():
        match = re.match(r"^#{1,6}\s+(.+?)\s*$", line)
        if match is not None:
            return match.group(1)
    return Path(source_path).stem


def _sha256(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()
