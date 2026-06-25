import type { ConfigService } from '@nestjs/config';

import { buildDataSourceOptionsFromEnv, buildTypeOrmOptions } from './database.config';

function createConfigService(values: Record<string, unknown>): ConfigService {
  return {
    get: <T>(key: string) => values[key] as T,
  } as ConfigService;
}

describe('buildTypeOrmOptions', () => {
  it('builds a postgres config by default', () => {
    const config = createConfigService({
      DB_LOGGING: false,
      DB_DATABASE: 'app',
      DB_HOST: 'localhost',
      DB_PASSWORD: 'app',
      DB_PORT: 5432,
      DB_TYPE: 'postgres',
      DB_USERNAME: 'app',
    });

    const options = buildTypeOrmOptions(config);

    expect(options.type).toBe('postgres');
    expect(options.autoLoadEntities).toBe(true);
    if ('uuidExtension' in options) {
      expect(options.uuidExtension).toBe('pgcrypto');
    }
  });

  it('builds a postgres config when requested', () => {
    const config = createConfigService({
      DB_DATABASE: 'app',
      DB_HOST: 'localhost',
      DB_LOGGING: true,
      DB_PASSWORD: 'secret',
      DB_PORT: 5433,
      DB_TYPE: 'postgres',
      DB_USERNAME: 'app',
    });

    const options = buildTypeOrmOptions(config);

    expect(options.type).toBe('postgres');
    expect(options.logging).toBe(true);
    if ('port' in options) {
      expect(options.port).toBe(5433);
    }
  });

  it('keeps the sqljs branch for isolated tests', () => {
    const config = createConfigService({ DB_TYPE: 'sqljs' });

    const options = buildTypeOrmOptions(config);

    expect(options.type).toBe('sqljs');
    expect(options.synchronize).toBe(true);
  });
});

describe('buildDataSourceOptionsFromEnv', () => {
  it('defaults to postgres/5432 for migrations', () => {
    const options = buildDataSourceOptionsFromEnv({});

    expect(options.type).toBe('postgres');
    if ('port' in options) {
      expect(options.port).toBe(5432);
    }
    if ('uuidExtension' in options) {
      expect(options.uuidExtension).toBe('pgcrypto');
    }
  });
});
