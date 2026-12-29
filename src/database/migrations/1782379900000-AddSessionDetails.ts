import { type MigrationInterface, type QueryRunner } from 'typeorm';

export class AddSessionDetails1782379900000 implements MigrationInterface {
  name = 'AddSessionDetails1782379900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE sessions
        ADD COLUMN song_title varchar(100),
        ADD COLUMN memo varchar(200),
        ADD COLUMN failure_reason varchar(32)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE sessions
        DROP COLUMN song_title,
        DROP COLUMN memo,
        DROP COLUMN failure_reason
    `);
  }
}
