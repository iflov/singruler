from __future__ import annotations

from dataclasses import fields
from pathlib import Path

from worker_rag.config import EMBEDDING_DIM
from worker_rag.db import (
    FEEDBACK_CITATION_INSERT_COLUMNS,
    FEEDBACK_INSERT_COLUMNS,
    KB_CHUNK_INSERT_COLUMNS,
    KB_DOCUMENT_INSERT_COLUMNS,
)
from worker_rag.models import Chunk, FeedbackResult

REPO_ROOT = Path(__file__).resolve().parents[2]


def read_repo_file(path: str) -> str:
    return (REPO_ROOT / path).read_text(encoding="utf-8")


def test_embedding_dimension_matches_migration_and_entity_contract() -> None:
    migration_source = read_repo_file("src/database/migrations/1782378800000-ResizeKbEmbedding.ts")
    chunk_entity_source = read_repo_file("src/feedback/entities/kb-chunk.entity.ts")

    assert EMBEDDING_DIM == 1024
    assert "TYPE vector(1024)" in migration_source
    assert "type: 'vector'" in chunk_entity_source
    assert "length: 1024" in chunk_entity_source


def test_worker_models_db_columns_entities_and_response_are_bound() -> None:
    chunk_fields = {field.name for field in fields(Chunk)}
    feedback_fields = {field.name for field in fields(FeedbackResult)}
    db_source = read_repo_file("worker-rag/worker_rag/db.py")
    service_source = read_repo_file("src/feedback/feedback.service.ts")
    kb_document_entity = read_repo_file("src/feedback/entities/kb-document.entity.ts")
    kb_chunk_entity = read_repo_file("src/feedback/entities/kb-chunk.entity.ts")
    feedback_entity = read_repo_file("src/feedback/entities/feedback.entity.ts")
    citation_entity = read_repo_file("src/feedback/entities/feedback-citation.entity.ts")

    for field in {"id", "doc_id", "doc_title", "source_path", "chunk_index", "content"}:
        assert field in chunk_fields
    for field in {"body", "cited_chunk_ids", "flags_hash", "model", "session_id", "status"}:
        assert field in feedback_fields

    for column in KB_DOCUMENT_INSERT_COLUMNS:
        assert column in db_source
        assert f"name: '{column}'" in kb_document_entity or column == "type"
    for column in KB_CHUNK_INSERT_COLUMNS:
        assert column in db_source
        assert f"name: '{column}'" in kb_chunk_entity
    for column in FEEDBACK_INSERT_COLUMNS:
        assert column in db_source
        assert f"name: '{column}'" in feedback_entity
    for column in FEEDBACK_CITATION_INSERT_COLUMNS:
        assert column in db_source
        assert f"name: '{column}'" in citation_entity

    assert "FeedbackResponse" in service_source
    assert "CitationResponse" in service_source
    assert "citations" in service_source
    assert "docTitle" in service_source
    assert "sourcePath" in service_source
