import { type MigrationInterface, type QueryRunner } from 'typeorm';

export class AddOauthIdentities1782375500000 implements MigrationInterface {
  name = 'AddOauthIdentities1782375500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE oauth_identities (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        provider varchar(32) NOT NULL,
        provider_user_id varchar(255) NOT NULL,
        email varchar(320),
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT fk_oauth_identities_user
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        CONSTRAINT oauth_identities_provider_user_unique UNIQUE (provider, provider_user_id)
      )
    `);
    await queryRunner.query(
      'CREATE INDEX idx_oauth_identities_user_id ON oauth_identities (user_id)',
    );
    await queryRunner.query(
      'ALTER TABLE auth_events DROP CONSTRAINT IF EXISTS auth_events_type_check',
    );
    await queryRunner.query(`
      ALTER TABLE auth_events
      ADD CONSTRAINT auth_events_type_check
      CHECK (type IN ('login', 'rotate', 'revoke', 'register', 'oauth_login'))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE auth_events DROP CONSTRAINT IF EXISTS auth_events_type_check',
    );
    await queryRunner.query(`
      ALTER TABLE auth_events
      ADD CONSTRAINT auth_events_type_check
      CHECK (type IN ('login', 'rotate', 'revoke', 'register'))
    `);
    await queryRunner.query('DROP INDEX IF EXISTS idx_oauth_identities_user_id');
    await queryRunner.query('DROP TABLE IF EXISTS oauth_identities');
  }
}
