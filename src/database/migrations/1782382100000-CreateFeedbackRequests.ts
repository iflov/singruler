import { type MigrationInterface, type QueryRunner } from 'typeorm';

export class CreateFeedbackRequests1782382100000 implements MigrationInterface {
  name = 'CreateFeedbackRequests1782382100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE feedback_requests (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        status varchar(16) NOT NULL,
        failure_reason varchar(32),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT feedback_requests_status_ck
          CHECK (status IN ('queued', 'retrying', 'succeeded', 'failed'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX feedback_requests_session_created_at_idx
      ON feedback_requests (session_id, created_at)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE feedback_requests');
  }
}
