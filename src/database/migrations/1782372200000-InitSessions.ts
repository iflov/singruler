import { type MigrationInterface, type QueryRunner } from 'typeorm';

export class InitSessions1782372200000 implements MigrationInterface {
  name = 'InitSessions1782372200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        object_key text NOT NULL,
        original_filename varchar(255),
        content_type varchar(128),
        status varchar(16) NOT NULL DEFAULT 'pending',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT sessions_status_check
          CHECK (status IN ('pending', 'uploaded', 'processing', 'analyzed', 'failed')),
        CONSTRAINT fk_sessions_user
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    await queryRunner.query('CREATE INDEX idx_sessions_user_id ON sessions (user_id)');

    await queryRunner.query(`
      CREATE TABLE session_metrics (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        session_id uuid NOT NULL,
        duration_s double precision,
        voiced_ratio double precision,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT fk_session_metrics_session
          FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      'CREATE UNIQUE INDEX uniq_session_metrics_session_id ON session_metrics (session_id)',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS uniq_session_metrics_session_id');
    await queryRunner.query('DROP TABLE IF EXISTS session_metrics');
    await queryRunner.query('DROP INDEX IF EXISTS idx_sessions_user_id');
    await queryRunner.query('DROP TABLE IF EXISTS sessions');
  }
}
