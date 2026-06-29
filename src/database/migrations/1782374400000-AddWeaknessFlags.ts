import { type MigrationInterface, type QueryRunner } from 'typeorm';

export class AddWeaknessFlags1782374400000 implements MigrationInterface {
  name = 'AddWeaknessFlags1782374400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE weakness_flags (
        id uuid NOT NULL DEFAULT gen_random_uuid(),
        session_id uuid NOT NULL,
        tag varchar(64) NOT NULL,
        severity varchar(16) NOT NULL,
        evidence jsonb NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT weakness_flags_pkey PRIMARY KEY (id),
        CONSTRAINT weakness_flags_session_tag_uq UNIQUE (session_id, tag),
        CONSTRAINT weakness_flags_session_fk
          FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      'CREATE INDEX weakness_flags_session_id_idx ON weakness_flags (session_id)',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS weakness_flags_session_id_idx');
    await queryRunner.query('DROP TABLE IF EXISTS weakness_flags');
  }
}
