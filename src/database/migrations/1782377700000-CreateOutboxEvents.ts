import { type MigrationInterface, type QueryRunner } from 'typeorm';

export class CreateOutboxEvents1782377700000 implements MigrationInterface {
  name = 'CreateOutboxEvents1782377700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE outbox_events (
        id uuid NOT NULL DEFAULT gen_random_uuid(),
        aggregate_id uuid NOT NULL,
        event_type varchar(64) NOT NULL,
        payload jsonb NOT NULL,
        attempt_count integer NOT NULL DEFAULT 0,
        available_at timestamptz NOT NULL DEFAULT now(),
        dispatched_at timestamptz NULL,
        last_error text NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT outbox_events_pkey PRIMARY KEY (id),
        CONSTRAINT outbox_events_aggregate_type_uq UNIQUE (aggregate_id, event_type),
        CONSTRAINT outbox_events_session_fk
          FOREIGN KEY (aggregate_id) REFERENCES sessions(id) ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX outbox_events_pending_idx
      ON outbox_events (available_at, created_at)
      WHERE dispatched_at IS NULL
    `);
    await queryRunner.query(`
      CREATE TABLE analysis_job_receipts (
        outbox_id uuid NOT NULL,
        completed_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT analysis_job_receipts_pkey PRIMARY KEY (outbox_id)
      )
    `);
    await queryRunner.query(`
      INSERT INTO outbox_events (aggregate_id, event_type, payload)
      SELECT
        id,
        'analysis.requested',
        jsonb_build_object('objectKey', object_key, 'sessionId', id, 'userId', user_id)
      FROM sessions
      WHERE status = 'uploaded'
      ON CONFLICT (aggregate_id, event_type) DO NOTHING
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS analysis_job_receipts');
    await queryRunner.query('DROP INDEX IF EXISTS outbox_events_pending_idx');
    await queryRunner.query('DROP TABLE IF EXISTS outbox_events');
  }
}
