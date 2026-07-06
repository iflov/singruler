"""Behavioral tests for reindex feedback-invalidation against real Postgres.

These exercise the actual PostgresRagStore SQL. They build a scratch database
with a faithful minimal schema (same FKs / ON DELETE CASCADE as migration
1782376600000) and skip when Postgres is unreachable, so the infra-free suite
still runs everywhere while CI-with-Postgres gets real behavioral coverage.
"""
from __future__ import annotations

import os

import pytest

psycopg = pytest.importorskip("psycopg")

from worker_rag.config import load_config
from worker_rag.db import ChunkWrite, PostgresRagStore

ADMIN_DSN = os.getenv("PG_DSN", "postgresql://app:app@localhost:5432/app")
SCRATCH_DB = "rag_verify_pytest"
SCRATCH_DSN = ADMIN_DSN.rsplit("/", 1)[0] + f"/{SCRATCH_DB}"

SCHEMA = """
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE sessions (id uuid PRIMARY KEY);
CREATE TABLE kb_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_path text UNIQUE NOT NULL,
  title text NOT NULL,
  type varchar(16) NOT NULL DEFAULT 'technique',
  content_hash varchar(64) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE kb_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_id uuid NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
  chunk_index int NOT NULL,
  content text NOT NULL,
  content_hash varchar(64) NOT NULL,
  embedding vector(3072) NOT NULL,
  embedding_model varchar(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(doc_id, chunk_index)
);
CREATE TABLE feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  body text NOT NULL,
  model varchar(64) NOT NULL,
  status varchar(16) NOT NULL,
  flags_hash varchar(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE feedback_citations (
  feedback_id uuid NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
  chunk_id uuid NOT NULL REFERENCES kb_chunks(id) ON DELETE CASCADE,
  PRIMARY KEY (feedback_id, chunk_id)
);
"""

ZERO_VEC = "[" + ",".join("0" for _ in range(3072)) + "]"


@pytest.fixture()
def store() -> PostgresRagStore:
    try:
        with psycopg.connect(ADMIN_DSN, autocommit=True, connect_timeout=2) as conn:
            conn.execute(f"DROP DATABASE IF EXISTS {SCRATCH_DB} WITH (FORCE)")
            conn.execute(f"CREATE DATABASE {SCRATCH_DB}")
    except psycopg.OperationalError as error:
        pytest.skip(f"Postgres unreachable: {error}")
    with psycopg.connect(SCRATCH_DSN) as conn:
        conn.execute(SCHEMA)
        conn.commit()

    config = load_config()
    scratch_config = config.__class__(**{**config.__dict__, "pg_dsn": SCRATCH_DSN})
    yield PostgresRagStore(scratch_config)

    with psycopg.connect(ADMIN_DSN, autocommit=True) as conn:
        conn.execute(f"DROP DATABASE IF EXISTS {SCRATCH_DB} WITH (FORCE)")


def _seed_grounded_feedback(conn, *, source_path: str, chunk_indexes: list[int], cited_index: int) -> str:
    session = conn.execute(
        "INSERT INTO sessions (id) VALUES (gen_random_uuid()) RETURNING id"
    ).fetchone()
    doc = conn.execute(
        "INSERT INTO kb_documents (source_path, title, content_hash) "
        "VALUES (%s, %s, 'h') RETURNING id",
        (source_path, source_path),
    ).fetchone()
    cited_chunk_id = None
    for index in chunk_indexes:
        chunk = conn.execute(
            "INSERT INTO kb_chunks (doc_id, chunk_index, content, content_hash, "
            "embedding, embedding_model) VALUES (%s, %s, %s, %s, %s::vector, %s) RETURNING id",
            (doc["id"], index, "c", f"ch{index}", ZERO_VEC, "text-embedding-3-large"),
        ).fetchone()
        if index == cited_index:
            cited_chunk_id = chunk["id"]
    feedback = conn.execute(
        "INSERT INTO feedback (session_id, body, model, status, flags_hash) "
        "VALUES (%s, 'b', 'm', 'grounded', 'fh') RETURNING id",
        (session["id"],),
    ).fetchone()
    conn.execute(
        "INSERT INTO feedback_citations (feedback_id, chunk_id) VALUES (%s, %s)",
        (feedback["id"], cited_chunk_id),
    )
    return str(feedback["id"])


def _feedback_exists(feedback_id: str) -> bool:
    with psycopg.connect(SCRATCH_DSN) as conn:
        return conn.execute("SELECT 1 FROM feedback WHERE id = %s", (feedback_id,)).fetchone() is not None


def test_delete_documents_missing_invalidates_only_citing_feedback(store: PostgresRagStore) -> None:
    with psycopg.connect(SCRATCH_DSN, row_factory=psycopg.rows.dict_row) as conn:
        gone = _seed_grounded_feedback(conn, source_path="gone.md", chunk_indexes=[0], cited_index=0)
        keep = _seed_grounded_feedback(conn, source_path="keep.md", chunk_indexes=[0], cited_index=0)
        conn.commit()

    deleted = store.delete_documents_missing(["keep.md"])

    assert deleted == 1
    assert not _feedback_exists(gone), "feedback citing a removed document must be invalidated"
    assert _feedback_exists(keep), "feedback citing a surviving document must remain"


def test_shrink_invalidates_feedback_citing_trailing_chunk(store: PostgresRagStore) -> None:
    with psycopg.connect(SCRATCH_DSN, row_factory=psycopg.rows.dict_row) as conn:
        feedback = _seed_grounded_feedback(
            conn, source_path="big.md", chunk_indexes=[0, 1], cited_index=1
        )
        conn.commit()

    store.refresh_document_chunks(
        chunk_count=1, chunks=[], content_hash="h2", source_path="big.md", title="big"
    )

    assert not _feedback_exists(feedback), "shrinking the doc must invalidate feedback citing the dropped chunk"


def test_in_place_content_change_invalidates_citing_feedback(store: PostgresRagStore) -> None:
    with psycopg.connect(SCRATCH_DSN, row_factory=psycopg.rows.dict_row) as conn:
        feedback = _seed_grounded_feedback(
            conn, source_path="edit.md", chunk_indexes=[0], cited_index=0
        )
        conn.commit()

    # Same chunk count, but chunk 0's content is rewritten (new content_hash).
    store.refresh_document_chunks(
        chunk_count=1,
        chunks=[
            ChunkWrite(
                chunk_index=0,
                content="rewritten",
                content_hash="new-hash",
                embedding=[0.0] * 3072,
                embedding_model="text-embedding-3-large",
            )
        ],
        content_hash="h2",
        source_path="edit.md",
        title="edit",
    )

    assert not _feedback_exists(feedback), "rewriting cited chunk content must invalidate grounded feedback"


def test_unrelated_document_edit_keeps_feedback(store: PostgresRagStore) -> None:
    with psycopg.connect(SCRATCH_DSN, row_factory=psycopg.rows.dict_row) as conn:
        feedback = _seed_grounded_feedback(
            conn, source_path="stable.md", chunk_indexes=[0], cited_index=0
        )
        conn.commit()

    # A different document is reindexed; the cited one is untouched.
    store.refresh_document_chunks(
        chunk_count=1,
        chunks=[
            ChunkWrite(
                chunk_index=0,
                content="other",
                content_hash="other-hash",
                embedding=[0.0] * 3072,
                embedding_model="text-embedding-3-large",
            )
        ],
        content_hash="h",
        source_path="other.md",
        title="other",
    )

    assert _feedback_exists(feedback), "editing an unrelated document must not invalidate feedback"
