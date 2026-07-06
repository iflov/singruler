import { type MigrationInterface, type QueryRunner } from 'typeorm';

export class CreateKbAndFeedback1782376600000 implements MigrationInterface {
  name = 'CreateKbAndFeedback1782376600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('CREATE EXTENSION IF NOT EXISTS pg_trgm');
    await queryRunner.query(`
      CREATE TABLE kb_documents (
        id uuid NOT NULL DEFAULT gen_random_uuid(),
        source_path text NOT NULL,
        title text NOT NULL,
        type varchar(16) NOT NULL,
        content_hash varchar(64) NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT kb_documents_pkey PRIMARY KEY (id),
        CONSTRAINT kb_documents_source_path_uq UNIQUE (source_path),
        CONSTRAINT kb_documents_type_ck CHECK (type IN ('technique', 'journal'))
      )
    `);
    await queryRunner.query(`
      CREATE TABLE kb_chunks (
        id uuid NOT NULL DEFAULT gen_random_uuid(),
        doc_id uuid NOT NULL,
        chunk_index integer NOT NULL,
        content text NOT NULL,
        content_hash varchar(64) NOT NULL,
        embedding vector(3072) NOT NULL,
        embedding_model varchar(64) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT kb_chunks_pkey PRIMARY KEY (id),
        CONSTRAINT kb_chunks_doc_index_uq UNIQUE (doc_id, chunk_index),
        CONSTRAINT kb_chunks_doc_fk
          FOREIGN KEY (doc_id) REFERENCES kb_documents(id) ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE TABLE feedback (
        id uuid NOT NULL DEFAULT gen_random_uuid(),
        session_id uuid NOT NULL,
        body text NOT NULL,
        model varchar(64) NOT NULL,
        status varchar(16) NOT NULL,
        flags_hash varchar(64) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT feedback_pkey PRIMARY KEY (id),
        CONSTRAINT feedback_status_ck CHECK (status IN ('grounded', 'no_evidence')),
        CONSTRAINT feedback_session_fk
          FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE TABLE feedback_citations (
        feedback_id uuid NOT NULL,
        chunk_id uuid NOT NULL,
        CONSTRAINT feedback_citations_pkey PRIMARY KEY (feedback_id, chunk_id),
        CONSTRAINT feedback_citations_feedback_fk
          FOREIGN KEY (feedback_id) REFERENCES feedback(id) ON DELETE CASCADE,
        CONSTRAINT feedback_citations_chunk_fk
          FOREIGN KEY (chunk_id) REFERENCES kb_chunks(id) ON DELETE CASCADE
      )
    `);

    await queryRunner.query('CREATE INDEX kb_chunks_doc_id_idx ON kb_chunks (doc_id)');
    await queryRunner.query(
      'CREATE INDEX kb_chunks_content_trgm_idx ON kb_chunks USING gin (content gin_trgm_ops)',
    );
    await queryRunner.query('CREATE INDEX feedback_session_id_idx ON feedback (session_id)');
    await queryRunner.query('CREATE INDEX feedback_flags_hash_idx ON feedback (flags_hash)');
    // No ANN index on embedding in this slice: vector(3072) exceeds pgvector ivfflat/hnsw
    // index limits on the target stack. Use exact scan until the ADR trigger is reached.
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS feedback_flags_hash_idx');
    await queryRunner.query('DROP INDEX IF EXISTS feedback_session_id_idx');
    await queryRunner.query('DROP INDEX IF EXISTS kb_chunks_content_trgm_idx');
    await queryRunner.query('DROP INDEX IF EXISTS kb_chunks_doc_id_idx');
    await queryRunner.query('DROP TABLE IF EXISTS feedback_citations');
    await queryRunner.query('DROP TABLE IF EXISTS feedback');
    await queryRunner.query('DROP TABLE IF EXISTS kb_chunks');
    await queryRunner.query('DROP TABLE IF EXISTS kb_documents');
  }
}
