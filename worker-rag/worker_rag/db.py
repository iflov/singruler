from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable, Literal
from uuid import UUID

import psycopg
from psycopg.rows import dict_row

from .config import NO_EVIDENCE_BODY, WorkerConfig
from .models import Chunk, FeedbackResult, JobOwnershipError, ScoredChunk, WeaknessFlag
from .search import cosine_similarity_from_pgvector_distance

KB_DOCUMENT_INSERT_COLUMNS = ("source_path", "title", "type", "content_hash")
KB_CHUNK_INSERT_COLUMNS = (
    "doc_id",
    "chunk_index",
    "content",
    "content_hash",
    "embedding",
    "embedding_model",
)
FEEDBACK_INSERT_COLUMNS = ("session_id", "body", "model", "status", "flags_hash")
FEEDBACK_CITATION_INSERT_COLUMNS = ("feedback_id", "chunk_id")


@dataclass(frozen=True)
class DocumentRecord:
    id: str
    source_path: str
    content_hash: str


@dataclass(frozen=True)
class ChunkWrite:
    chunk_index: int
    content: str
    content_hash: str
    embedding: list[float]
    embedding_model: str


class PostgresRagStore:
    def __init__(self, config: WorkerConfig) -> None:
        self.config = config

    def record_request_status(
        self,
        request_id: UUID,
        session_id: UUID,
        status: Literal["retrying", "succeeded", "failed"],
        failure_reason: str | None,
    ) -> None:
        with psycopg.connect(self.config.pg_dsn) as conn:
            conn.execute(
                """
                UPDATE feedback_requests
                SET status = %s, failure_reason = %s, updated_at = now()
                WHERE id = %s AND session_id = %s AND status <> 'succeeded'
                """,
                (status, failure_reason, request_id, session_id),
            )

    def assert_session_owned(self, session_id: str, user_id: str) -> None:
        with psycopg.connect(self.config.pg_dsn) as conn:
            row = conn.execute(
                "SELECT 1 FROM sessions WHERE id = %s AND user_id = %s",
                (session_id, user_id),
            ).fetchone()
        if row is None:
            raise JobOwnershipError("Feedback job userId does not own session")

    def read_weakness_flags(self, session_id: str) -> list[WeaknessFlag]:
        with psycopg.connect(self.config.pg_dsn, row_factory=dict_row) as conn:
            rows = conn.execute(
                """
                SELECT tag, severity, evidence
                FROM weakness_flags
                WHERE session_id = %s
                ORDER BY tag ASC
                """,
                (session_id,),
            ).fetchall()
        return [
            WeaknessFlag(
                evidence=dict(row["evidence"]),
                severity=str(row["severity"]),
                tag=str(row["tag"]),
            )
            for row in rows
        ]

    def find_cached_grounded_feedback(
        self,
        session_id: str,
        flags_hash: str,
    ) -> FeedbackResult | None:
        with psycopg.connect(self.config.pg_dsn, row_factory=dict_row) as conn:
            row = conn.execute(
                """
                SELECT id, session_id, body, model, status, flags_hash, created_at
                FROM feedback
                WHERE session_id = %s AND flags_hash = %s AND status = 'grounded'
                  AND model = %s
                  AND EXISTS (
                    SELECT 1 FROM feedback_citations fc WHERE fc.feedback_id = feedback.id
                  )
                ORDER BY created_at DESC
                LIMIT 1
                """,
                (session_id, flags_hash, self.config.generation_model),
            ).fetchone()
            if row is None:
                return None
            citation_rows = conn.execute(
                """
                SELECT chunk_id
                FROM feedback_citations
                WHERE feedback_id = %s
                ORDER BY chunk_id ASC
                """,
                (row["id"],),
            ).fetchall()
        return FeedbackResult(
            body=str(row["body"]),
            cited_chunk_ids=[str(citation["chunk_id"]) for citation in citation_rows],
            created_at=str(row["created_at"]),
            flags_hash=str(row["flags_hash"]),
            id=str(row["id"]),
            model=str(row["model"]),
            session_id=str(row["session_id"]),
            status=str(row["status"]),
        )

    def count_chunks_missing_vector(self) -> int:
        with psycopg.connect(self.config.pg_dsn, row_factory=dict_row) as conn:
            row = conn.execute(
                """
                SELECT count(*) AS missing
                FROM kb_chunks
                WHERE embedding IS NULL OR embedding_model <> %s
                """,
                (self.config.embedding_model,),
            ).fetchone()
        return int(row["missing"]) if row is not None else 0

    def vector_candidates(self, embedding: list[float], limit: int) -> list[ScoredChunk]:
        vector = _vector_literal(embedding)
        with psycopg.connect(self.config.pg_dsn, row_factory=dict_row) as conn:
            rows = conn.execute(
                """
                SELECT
                  kc.id,
                  kc.doc_id,
                  kd.title AS doc_title,
                  kd.source_path,
                  kc.chunk_index,
                  kc.content,
                  kc.content_hash,
                  kc.embedding_model,
                  kc.embedding <=> %s::vector AS distance
                FROM kb_chunks kc
                JOIN kb_documents kd ON kd.id = kc.doc_id
                WHERE kc.embedding_model = %s AND kc.embedding IS NOT NULL
                ORDER BY kc.embedding <=> %s::vector ASC
                LIMIT %s
                """,
                (vector, self.config.embedding_model, vector, limit),
            ).fetchall()
        return [_row_to_scored_chunk(row, vector_distance=float(row["distance"])) for row in rows]

    def trgm_candidates(self, query_text: str, limit: int) -> list[ScoredChunk]:
        with psycopg.connect(self.config.pg_dsn, row_factory=dict_row) as conn:
            rows = conn.execute(
                """
                SELECT
                  kc.id,
                  kc.doc_id,
                  kd.title AS doc_title,
                  kd.source_path,
                  kc.chunk_index,
                  kc.content,
                  kc.content_hash,
                  kc.embedding_model,
                  similarity(kc.content, %s) AS trigram_similarity
                FROM kb_chunks kc
                JOIN kb_documents kd ON kd.id = kc.doc_id
                ORDER BY similarity(kc.content, %s) DESC
                LIMIT %s
                """,
                (query_text, query_text, limit),
            ).fetchall()
        return [
            _row_to_scored_chunk(row, trigram_similarity=float(row["trigram_similarity"]))
            for row in rows
        ]

    def store_no_evidence(
        self,
        session_id: str,
        *,
        flags_hash: str,
        model: str,
    ) -> FeedbackResult:
        return self.replace_feedback(
            session_id,
            body=NO_EVIDENCE_BODY,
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
        with psycopg.connect(self.config.pg_dsn, row_factory=dict_row) as conn:
            with conn.transaction():
                conn.execute("DELETE FROM feedback WHERE session_id = %s", (session_id,))
                row = conn.execute(
                    """
                    INSERT INTO feedback (session_id, body, model, status, flags_hash)
                    VALUES (%s, %s, %s, %s, %s)
                    RETURNING id, created_at
                    """,
                    (session_id, body, model, status, flags_hash),
                ).fetchone()
                if row is None:
                    raise RuntimeError("feedback insert did not return a row")
                feedback_id = str(row["id"])
                for chunk_id in chunk_ids:
                    conn.execute(
                        """
                        INSERT INTO feedback_citations (feedback_id, chunk_id)
                        VALUES (%s, %s)
                        ON CONFLICT DO NOTHING
                        """,
                        (feedback_id, chunk_id),
                    )
        return FeedbackResult(
            body=body,
            cited_chunk_ids=list(chunk_ids),
            created_at=str(row["created_at"]),
            flags_hash=flags_hash,
            id=feedback_id,
            model=model,
            session_id=session_id,
            status=status,
        )

    def get_document_by_path(self, source_path: str) -> DocumentRecord | None:
        with psycopg.connect(self.config.pg_dsn, row_factory=dict_row) as conn:
            row = conn.execute(
                """
                SELECT id, source_path, content_hash
                FROM kb_documents
                WHERE source_path = %s
                """,
                (source_path,),
            ).fetchone()
        if row is None:
            return None
        return DocumentRecord(
            content_hash=str(row["content_hash"]),
            id=str(row["id"]),
            source_path=str(row["source_path"]),
        )

    def get_chunk_hashes(self, doc_id: str, embedding_model: str) -> dict[int, str]:
        """Hashes of chunks that already hold a vector of this model."""
        with psycopg.connect(self.config.pg_dsn, row_factory=dict_row) as conn:
            rows = conn.execute(
                """
                SELECT chunk_index, content_hash
                FROM kb_chunks
                WHERE doc_id = %s AND embedding_model = %s AND embedding IS NOT NULL
                """,
                (doc_id, embedding_model),
            ).fetchall()
        return {int(row["chunk_index"]): str(row["content_hash"]) for row in rows}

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
        with psycopg.connect(self.config.pg_dsn, row_factory=dict_row) as conn:
            with conn.transaction():
                row = conn.execute(
                    """
                    INSERT INTO kb_documents (source_path, title, type, content_hash)
                    VALUES (%s, %s, %s, %s)
                    ON CONFLICT (source_path)
                    DO UPDATE SET
                      title = EXCLUDED.title,
                      type = EXCLUDED.type,
                      content_hash = EXCLUDED.content_hash,
                      updated_at = now()
                    RETURNING id
                    """,
                    (source_path, title, type_, content_hash),
                ).fetchone()
                if row is None:
                    raise RuntimeError("document upsert did not return id")
                doc_id = str(row["id"])
                # The upsert overwrites content in place while keeping the same
                # chunk id. Invalidate grounded feedback citing chunks whose content
                # changed, so it never rests on rewritten evidence. A chunk that is
                # only re-embedded for a new model keeps its text and its feedback.
                # Compare the text: reverting the resize migration blanks the hashes.
                if chunks:
                    conn.execute(
                        """
                        DELETE FROM feedback
                        WHERE id IN (
                          SELECT fc.feedback_id
                          FROM feedback_citations fc
                          JOIN kb_chunks kc ON kc.id = fc.chunk_id
                          JOIN unnest(%s::int[], %s::text[]) AS incoming(chunk_index, content)
                            ON incoming.chunk_index = kc.chunk_index
                          WHERE kc.doc_id = %s AND kc.content <> incoming.content
                        )
                        """,
                        (
                            [chunk.chunk_index for chunk in chunks],
                            [chunk.content for chunk in chunks],
                            doc_id,
                        ),
                    )
                for chunk in chunks:
                    conn.execute(
                        """
                        INSERT INTO kb_chunks (
                          doc_id,
                          chunk_index,
                          content,
                          content_hash,
                          embedding,
                          embedding_model
                        )
                        VALUES (%s, %s, %s, %s, %s::vector, %s)
                        ON CONFLICT (doc_id, chunk_index)
                        DO UPDATE SET
                          content = EXCLUDED.content,
                          content_hash = EXCLUDED.content_hash,
                          embedding = EXCLUDED.embedding,
                          embedding_model = EXCLUDED.embedding_model
                        """,
                        (
                            doc_id,
                            chunk.chunk_index,
                            chunk.content,
                            chunk.content_hash,
                            _vector_literal(chunk.embedding),
                            chunk.embedding_model,
                        ),
                    )
                # Drop grounded feedback whose citations point at chunks this
                # shrunk document is about to remove, so a later read never
                # serves grounded feedback with vanished evidence.
                conn.execute(
                    """
                    DELETE FROM feedback
                    WHERE id IN (
                      SELECT fc.feedback_id
                      FROM feedback_citations fc
                      JOIN kb_chunks kc ON kc.id = fc.chunk_id
                      WHERE kc.doc_id = %s AND kc.chunk_index >= %s
                    )
                    """,
                    (doc_id, chunk_count),
                )
                conn.execute(
                    "DELETE FROM kb_chunks WHERE doc_id = %s AND chunk_index >= %s",
                    (doc_id, chunk_count),
                )

    def delete_documents_missing(self, source_paths: Iterable[str]) -> int:
        paths = list(source_paths)
        if not paths:
            return 0
        with psycopg.connect(self.config.pg_dsn) as conn:
            with conn.transaction():
                # Invalidate grounded feedback citing chunks of documents that
                # are about to be removed, before the cascade deletes those
                # citation rows and leaves feedback grounded with no evidence.
                conn.execute(
                    """
                    DELETE FROM feedback
                    WHERE id IN (
                      SELECT fc.feedback_id
                      FROM feedback_citations fc
                      JOIN kb_chunks kc ON kc.id = fc.chunk_id
                      JOIN kb_documents kd ON kd.id = kc.doc_id
                      WHERE NOT (kd.source_path = ANY(%s))
                    )
                    """,
                    (paths,),
                )
                cursor = conn.execute(
                    "DELETE FROM kb_documents WHERE NOT (source_path = ANY(%s))",
                    (paths,),
                )
        return cursor.rowcount if cursor.rowcount is not None else 0


def _row_to_scored_chunk(
    row: dict[str, object],
    *,
    trigram_similarity: float | None = None,
    vector_distance: float | None = None,
) -> ScoredChunk:
    return ScoredChunk(
        chunk=Chunk(
            content=str(row["content"]),
            content_hash=str(row["content_hash"]),
            chunk_index=int(row["chunk_index"]),
            doc_id=str(row["doc_id"]),
            doc_title=str(row["doc_title"]),
            embedding_model=str(row["embedding_model"]),
            id=str(row["id"]),
            source_path=str(row["source_path"]),
        ),
        trigram_similarity=trigram_similarity,
        vector_similarity=cosine_similarity_from_pgvector_distance(vector_distance)
        if vector_distance is not None
        else None,
    )


def _vector_literal(embedding: list[float]) -> str:
    return "[" + ",".join(f"{value:.9g}" for value in embedding) + "]"
