from __future__ import annotations

from dataclasses import dataclass, replace
from pathlib import Path

from worker_rag.config import EMBEDDING_DIM, GENERATION_MODEL, WorkerConfig
from worker_rag.db import ChunkWrite, DocumentRecord
from worker_rag.embedding import FakeEmbedding
from worker_rag.reindex import _chunk_markdown, run


def config(kb_dir: Path) -> WorkerConfig:
    return WorkerConfig(
        block_ms=1,
        consumer="test",
        embedding_dim=EMBEDDING_DIM,
        embedding_model="text-embedding-3-large",
        fake_providers=True,
        generation_model=GENERATION_MODEL,
        group="group",
        kb_dir=str(kb_dir),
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


def test_reindex_is_idempotent_and_only_embeds_changed_documents(tmp_path: Path) -> None:
    kb_dir = tmp_path / "kb"
    kb_dir.mkdir()
    (kb_dir / "breath.md").write_text("# Breath\n\nSupport breath with quiet onset.", encoding="utf-8")
    (kb_dir / "pitch.md").write_text("# Pitch\n\nKeep pitch centered.", encoding="utf-8")
    store = MemoryReindexStore()
    embedding = FakeEmbedding()

    first = run(config(kb_dir), embedding_port=embedding, store=store)
    second = run(config(kb_dir), embedding_port=embedding, store=store)
    (kb_dir / "pitch.md").write_text("# Pitch\n\nKeep pitch centered.\n\nAdd sirens.", encoding="utf-8")
    third = run(config(kb_dir), embedding_port=embedding, store=store)

    assert first.documents_seen == 2
    assert first.chunks_embedded == 2
    assert second.documents_changed == 0
    assert second.chunks_embedded == 0
    assert third.documents_changed == 1
    assert third.chunks_embedded == 1
    assert len(embedding.calls) == 3


def test_reindex_reembeds_unchanged_documents_when_the_model_changes(tmp_path: Path) -> None:
    kb_dir = tmp_path / "kb"
    kb_dir.mkdir()
    (kb_dir / "breath.md").write_text("# Breath\n\nSupport breath.", encoding="utf-8")
    store = MemoryReindexStore()
    embedding = FakeEmbedding()
    old = config(kb_dir)
    new = replace(old, embedding_model="another-model")

    run(old, embedding_port=embedding, store=store)
    changed = run(new, embedding_port=embedding, store=store)
    again = run(new, embedding_port=embedding, store=store)

    assert (changed.documents_changed, changed.chunks_embedded) == (1, 1)
    assert (again.documents_changed, again.chunks_embedded) == (0, 0)


def test_missing_kb_dir_does_not_delete_existing_documents(tmp_path: Path) -> None:
    store = MemoryReindexStore()
    store.documents["old.md"] = StoredDocument("doc-1", "old.md", "old-hash")

    report = run(config(tmp_path / "missing"), embedding_port=FakeEmbedding(), store=store)

    assert report.documents_seen == 0
    assert report.documents_deleted == 0
    assert "old.md" in store.documents


def test_chunk_markdown_prefers_headings_and_stays_deterministic() -> None:
    content = "# One\n\n" + ("a" * 1700) + "\n\n## Two\n\nshort"

    chunks = _chunk_markdown(content)

    assert chunks == _chunk_markdown(content)
    assert len(chunks) >= 2
    assert chunks[-1].endswith("short")


def test_chunk_markdown_drops_blocks_without_a_retrievable_token() -> None:
    chunks = _chunk_markdown("# One\n\n---\n\n***\n\n## Two\n\nreal content")

    assert all(chunk.strip(" -*\n") != "" for chunk in chunks)
    assert any("real content" in chunk for chunk in chunks)


@dataclass
class StoredDocument:
    id: str
    source_path: str
    content_hash: str


class MemoryReindexStore:
    def __init__(self) -> None:
        self.documents: dict[str, StoredDocument] = {}
        self.chunk_hashes: dict[str, dict[int, str]] = {}
        self.chunk_models: dict[str, dict[int, str]] = {}

    def get_document_by_path(self, source_path: str) -> DocumentRecord | None:
        document = self.documents.get(source_path)
        if document is None:
            return None
        return DocumentRecord(
            content_hash=document.content_hash,
            id=document.id,
            source_path=document.source_path,
        )

    def get_chunk_hashes(self, doc_id: str, embedding_model: str) -> dict[int, str]:
        models = self.chunk_models.get(doc_id, {})
        return {
            index: value
            for index, value in self.chunk_hashes.get(doc_id, {}).items()
            if models.get(index) == embedding_model
        }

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
        del title, type_
        doc_id = self.documents.get(source_path, StoredDocument("", "", "")).id
        if doc_id == "":
            doc_id = f"doc-{len(self.documents) + 1}"
        self.documents[source_path] = StoredDocument(
            content_hash=content_hash,
            id=doc_id,
            source_path=source_path,
        )
        self.chunk_hashes.setdefault(doc_id, {})
        for chunk in chunks:
            assert len(chunk.embedding) == EMBEDDING_DIM
            self.chunk_hashes[doc_id][chunk.chunk_index] = chunk.content_hash
            self.chunk_models.setdefault(doc_id, {})[chunk.chunk_index] = chunk.embedding_model
        self.chunk_hashes[doc_id] = {
            index: value
            for index, value in self.chunk_hashes.get(doc_id, {}).items()
            if index < chunk_count
        }

    def delete_documents_missing(self, source_paths: list[str]) -> int:
        if not source_paths:
            return 0
        keep = set(source_paths)
        before = len(self.documents)
        self.documents = {
            source_path: document
            for source_path, document in self.documents.items()
            if source_path in keep
        }
        return before - len(self.documents)

