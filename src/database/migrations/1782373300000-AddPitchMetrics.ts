import { type MigrationInterface, type QueryRunner } from 'typeorm';

export class AddPitchMetrics1782373300000 implements MigrationInterface {
  name = 'AddPitchMetrics1782373300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE session_metrics
        ADD COLUMN pitch_stability_cents double precision,
        ADD COLUMN f0_min_hz double precision,
        ADD COLUMN f0_max_hz double precision,
        ADD COLUMN longest_sustain_s double precision,
        ADD COLUMN voiced_frame_count integer,
        ADD COLUMN analyzer_version varchar(16),
        ADD COLUMN dynamic_range_st double precision
          GENERATED ALWAYS AS (
            CASE
              WHEN f0_min_hz IS NULL
                OR f0_max_hz IS NULL
                OR f0_min_hz <= 0
                OR f0_max_hz <= 0
              THEN NULL
              ELSE 12.0 * (ln(f0_max_hz / f0_min_hz) / ln(2.0))
            END
          ) STORED
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE session_metrics
        DROP COLUMN IF EXISTS dynamic_range_st,
        DROP COLUMN IF EXISTS analyzer_version,
        DROP COLUMN IF EXISTS voiced_frame_count,
        DROP COLUMN IF EXISTS longest_sustain_s,
        DROP COLUMN IF EXISTS f0_max_hz,
        DROP COLUMN IF EXISTS f0_min_hz,
        DROP COLUMN IF EXISTS pitch_stability_cents
    `);
  }
}
