import { type MigrationInterface, type QueryRunner } from 'typeorm';

// Vectors of different models cannot be converted, so both directions drop them.
// Run a KB reindex afterwards; until then feedback jobs store "no evidence".
export class ResizeKbEmbedding1782378800000 implements MigrationInterface {
  name = 'ResizeKbEmbedding1782378800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // Rows stay in place: feedback_citations reference kb_chunks.id with ON DELETE CASCADE.
    await queryRunner.query('ALTER TABLE kb_chunks ALTER COLUMN embedding DROP NOT NULL');
    await queryRunner.query(
      'ALTER TABLE kb_chunks ALTER COLUMN embedding TYPE vector(1024) USING NULL',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE kb_chunks
      ALTER COLUMN embedding TYPE vector(3072)
      USING array_fill(0::real, ARRAY[3072])::vector(3072)
    `);
    await queryRunner.query('ALTER TABLE kb_chunks ALTER COLUMN embedding SET NOT NULL');
    // The previous worker skips unchanged hashes. Blank them so its reindex rebuilds every vector.
    await queryRunner.query("UPDATE kb_chunks SET content_hash = ''");
    await queryRunner.query("UPDATE kb_documents SET content_hash = ''");
  }
}
