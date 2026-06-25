import { type MigrationInterface, type QueryRunner } from 'typeorm';

export class InitAuth1782371100000 implements MigrationInterface {
  name = 'InitAuth1782371100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('CREATE EXTENSION IF NOT EXISTS vector');
    await queryRunner.query('CREATE EXTENSION IF NOT EXISTS pgcrypto');

    await queryRunner.query(`
      CREATE TABLE users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email varchar(320) NOT NULL,
        password_hash varchar(255),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT users_email_unique UNIQUE (email)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE token_families (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        revoked_at timestamptz,
        revoke_reason varchar(64),
        CONSTRAINT fk_token_families_user
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    await queryRunner.query('CREATE INDEX idx_token_families_user_id ON token_families (user_id)');

    await queryRunner.query(`
      CREATE TABLE auth_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid,
        type varchar(16) NOT NULL,
        ip varchar(64),
        user_agent text,
        family_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT auth_events_type_check
          CHECK (type IN ('login', 'rotate', 'revoke', 'register')),
        CONSTRAINT fk_auth_events_user
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
        CONSTRAINT fk_auth_events_family
          FOREIGN KEY (family_id) REFERENCES token_families(id) ON DELETE SET NULL
      )
    `);
    await queryRunner.query('CREATE INDEX idx_auth_events_user_id ON auth_events (user_id)');
    await queryRunner.query('CREATE INDEX idx_auth_events_family_id ON auth_events (family_id)');
    await queryRunner.query('CREATE INDEX idx_auth_events_type ON auth_events (type)');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_auth_events_type');
    await queryRunner.query('DROP INDEX IF EXISTS idx_auth_events_family_id');
    await queryRunner.query('DROP INDEX IF EXISTS idx_auth_events_user_id');
    await queryRunner.query('DROP TABLE IF EXISTS auth_events');
    await queryRunner.query('DROP INDEX IF EXISTS idx_token_families_user_id');
    await queryRunner.query('DROP TABLE IF EXISTS token_families');
    await queryRunner.query('DROP TABLE IF EXISTS users');
  }
}
