import { validationSchema } from './env.validation';

const requiredValues = {
  JWT_ACCESS_SECRET: 'test-jwt-access-secret-with-at-least-32-chars',
};

describe('validationSchema', () => {
  describe('defaults', () => {
    it('fills all defaults when required secrets are provided', () => {
      const { value, error } = validationSchema.validate(requiredValues);

      expect(error).toBeUndefined();
      expect(value.NODE_ENV).toBe('development');
      expect(value.APP_NAME).toBe('barebones');
      expect(value.APP_PORT).toBe(3000);
      expect(value.APP_SWAGGER_PATH).toBe('docs');
      expect(value.APP_SWAGGER_TITLE).toBe('Barebones API');
      expect(value.APP_SWAGGER_DESCRIPTION).toBe('Reusable NestJS product scaffold');
      expect(value.LOG_LEVEL).toBe('info');
      expect(value.LOG_LOKI_ENABLED).toBe(false);
      expect(value.LOG_STDOUT_ENABLED).toBe(true);
      expect(value.LOKI_HOST).toBe('http://localhost:3100');
      expect(value.DOCKER_LOKI_HOST).toBe('http://localhost:3100');
      expect(value.LOKI_HOST_PORT).toBe(3100);
      expect(value.THROTTLE_TTL).toBe(60_000);
      expect(value.THROTTLE_LIMIT).toBe(100);
      expect(value.THROTTLE_TTL_UPLOAD).toBe(60_000);
      expect(value.THROTTLE_LIMIT_UPLOAD).toBe(10);
      expect(value.HEALTH_MEMORY_HEAP_THRESHOLD).toBe(536_870_912);
      expect(value.REDIS_ENABLED).toBe(true);
      expect(value.REDIS_HOST).toBe('localhost');
      expect(value.DOCKER_REDIS_HOST).toBe('redis');
      expect(value.REDIS_PORT).toBe(6379);
      expect(value.REDIS_HOST_PORT).toBe(6379);
      expect(value.REDIS_PASSWORD).toBe('');
      expect(value.REDIS_DB).toBe(0);
      expect(value.REDIS_KEY_PREFIX).toBe('');
      expect(value.SESSION_REDIS_ENABLED).toBe(true);
      expect(value.SESSION_REDIS_HOST).toBe('localhost');
      expect(value.DOCKER_SESSION_REDIS_HOST).toBe('redis-session');
      expect(value.SESSION_REDIS_PORT).toBe(6379);
      expect(value.SESSION_REDIS_HOST_PORT).toBe(6380);
      expect(value.SESSION_REDIS_PASSWORD).toBe('');
      expect(value.SESSION_REDIS_KEY_PREFIX).toBe('sess:');
      expect(value.CACHE_TTL).toBe(60_000);
      expect(value.BULLMQ_ENABLED).toBe(true);
      expect(value.BULLMQ_PREFIX).toBe('app');
      expect(value.PROMETHEUS_ENABLED).toBe(true);
      expect(value.PROMETHEUS_HOST_PORT).toBe(9090);
      expect(value.DB_TYPE).toBe('postgres');
      expect(value.DB_HOST).toBe('localhost');
      expect(value.DOCKER_DB_HOST).toBe('postgres');
      expect(value.DB_PORT).toBe(5432);
      expect(value.POSTGRES_HOST_PORT).toBe(5432);
      expect(value.DB_USERNAME).toBe('app');
      expect(value.DB_PASSWORD).toBe('app');
      expect(value.DB_DATABASE).toBe('app');
      expect(value.DB_LOGGING).toBe(false);
      expect(value.JWT_ACCESS_SECRET).toBe(requiredValues.JWT_ACCESS_SECRET);
      expect(value.JWT_ACCESS_TTL).toBe('900s');
      expect(value.JWT_REFRESH_TTL_DAYS).toBe(14);
      expect(value.REFRESH_COOKIE_NAME).toBe('rt');
      expect(value.COOKIE_SAMESITE).toBe('lax');
      expect(value.COOKIE_SECURE).toBe(false);
      expect(value.WEB_ORIGIN).toBe('http://localhost:3002');
      expect(value.OAUTH_ALLOWED_RETURN_ORIGINS).toBe('http://localhost:3002');
      expect(value.OAUTH_STATE_TTL_SEC).toBe(600);
      expect(value.GOOGLE_OAUTH_CLIENT_ID).toBe('');
      expect(value.GOOGLE_OAUTH_CLIENT_SECRET).toBe('');
      expect(value.GOOGLE_OAUTH_REDIRECT_URI).toBe(
        'http://localhost:3000/v1/auth/oauth/google/callback',
      );
      expect(value.GCS_BUCKET).toBe('singruler-local');
      expect(value.GCS_PROJECT_ID).toBe('singruler-local');
      expect(value.STORAGE_PROVIDER).toBe('gcs');
      expect(value.STORAGE_ENDPOINT).toBe('');
      expect(value.STORAGE_PUBLIC_ENDPOINT).toBe('');
      expect(value.SIGNED_URL_TTL_SEC).toBe(900);
      expect(value.STREAM_MAXLEN).toBeUndefined();
      expect(value.ANALYSIS_STREAM).toBe('analysis:jobs');
      expect(value.ANALYSIS_DLQ_STREAM).toBe('analysis:dlq');
      expect(value.ANALYSIS_GROUP).toBe('audio-workers');
      expect(value.FEEDBACK_STREAM).toBe('feedback:jobs');
      expect(value.FEEDBACK_DLQ_STREAM).toBe('feedback:dlq');
      expect(value.FEEDBACK_GROUP).toBe('rag-workers');
      expect(value.RAG_ADMIN_EMAILS).toBe('');
      expect(value.GRAFANA_HOST_PORT).toBe(3001);
    });

    it('requires JWT_ACCESS_SECRET', () => {
      const { error } = validationSchema.validate({});

      expect(error).toBeDefined();
      expect(error!.details[0].message).toContain('"JWT_ACCESS_SECRET" is required');
    });
  });

  describe('valid inputs', () => {
    it('accepts fully customized values', () => {
      const input = {
        ...requiredValues,
        NODE_ENV: 'production',
        APP_NAME: 'my-app',
        APP_PORT: 8080,
        APP_SWAGGER_PATH: 'api/docs',
        APP_SWAGGER_TITLE: 'My App API',
        APP_SWAGGER_DESCRIPTION: 'My custom app',
        LOG_LEVEL: 'debug',
        LOG_LOKI_ENABLED: true,
        LOG_STDOUT_ENABLED: false,
        LOKI_HOST: 'https://loki.example.com',
        DOCKER_LOKI_HOST: 'http://loki:3100',
        LOKI_HOST_PORT: 3101,
        THROTTLE_TTL: 30_000,
        THROTTLE_LIMIT: 50,
        THROTTLE_TTL_UPLOAD: 10_000,
        THROTTLE_LIMIT_UPLOAD: 5,
        HEALTH_MEMORY_HEAP_THRESHOLD: 1_073_741_824,
        REDIS_ENABLED: false,
        REDIS_HOST: 'redis.example.com',
        DOCKER_REDIS_HOST: 'redis-queue',
        REDIS_PORT: 6380,
        REDIS_HOST_PORT: 6380,
        REDIS_PASSWORD: 'secret',
        REDIS_DB: 2,
        REDIS_KEY_PREFIX: 'queue:',
        SESSION_REDIS_ENABLED: false,
        SESSION_REDIS_HOST: 'session.example.com',
        DOCKER_SESSION_REDIS_HOST: 'redis-session-prod',
        SESSION_REDIS_PORT: 6381,
        SESSION_REDIS_HOST_PORT: 6382,
        SESSION_REDIS_PASSWORD: 'session-secret',
        SESSION_REDIS_KEY_PREFIX: 'auth:',
        CACHE_TTL: 30_000,
        BULLMQ_ENABLED: false,
        BULLMQ_PREFIX: 'myapp',
        PROMETHEUS_ENABLED: false,
        PROMETHEUS_HOST_PORT: 9091,
        DB_TYPE: 'sqljs',
        DB_HOST: 'db.example.com',
        DOCKER_DB_HOST: 'postgres-prod',
        DB_PORT: 5433,
        POSTGRES_HOST_PORT: 5434,
        DB_USERNAME: 'app_prod',
        DB_PASSWORD: 'rootpass',
        DB_DATABASE: 'mydb',
        DB_LOGGING: true,
        JWT_ACCESS_TTL: '600s',
        JWT_REFRESH_TTL_DAYS: 30,
        REFRESH_COOKIE_NAME: 'refresh_token',
        COOKIE_SAMESITE: 'none',
        COOKIE_SECURE: true,
        WEB_ORIGIN: 'https://web.example.com,https://admin.example.com',
        OAUTH_ALLOWED_RETURN_ORIGINS: 'https://web.example.com,https://admin.example.com',
        OAUTH_STATE_TTL_SEC: 300,
        GOOGLE_OAUTH_CLIENT_ID: 'google-client-id.apps.googleusercontent.com',
        GOOGLE_OAUTH_CLIENT_SECRET: 'google-client-secret',
        GOOGLE_OAUTH_REDIRECT_URI: 'https://api.example.com/v1/auth/oauth/google/callback',
        GCS_BUCKET: 'singruler-prod',
        GCS_PROJECT_ID: 'singruler-project',
        STORAGE_PROVIDER: 'gcs',
        STORAGE_ENDPOINT: 'http://fake-gcs:4443',
        STORAGE_PUBLIC_ENDPOINT: 'http://localhost:4443',
        SIGNED_URL_TTL_SEC: 600,
        ANALYSIS_STREAM: 'analysis:custom',
        ANALYSIS_DLQ_STREAM: 'analysis:custom-dlq',
        ANALYSIS_GROUP: 'workers-prod',
        FEEDBACK_STREAM: 'feedback:custom',
        FEEDBACK_DLQ_STREAM: 'feedback:custom-dlq',
        FEEDBACK_GROUP: 'rag-workers-prod',
        RAG_ADMIN_EMAILS: 'admin@example.com,ops@example.com',
        GOOGLE_APPLICATION_CREDENTIALS: '/var/secrets/google/key.json',
        GRAFANA_HOST_PORT: 3002,
        GRAFANA_ADMIN_USER: 'admin',
        GRAFANA_ADMIN_PASSWORD: 'grafana-secret',
      };

      const { value, error } = validationSchema.validate(input);

      expect(error).toBeUndefined();
      expect(value.NODE_ENV).toBe('production');
      expect(value.APP_PORT).toBe(8080);
      expect(value.THROTTLE_TTL_UPLOAD).toBe(10_000);
      expect(value.THROTTLE_LIMIT_UPLOAD).toBe(5);
      expect(value.DB_TYPE).toBe('sqljs');
      expect(value.REDIS_DB).toBe(2);
      expect(value.SESSION_REDIS_KEY_PREFIX).toBe('auth:');
      expect(value.JWT_REFRESH_TTL_DAYS).toBe(30);
      expect(value.COOKIE_SAMESITE).toBe('none');
      expect(value.COOKIE_SECURE).toBe(true);
      expect(value.WEB_ORIGIN).toBe('https://web.example.com,https://admin.example.com');
      expect(value.OAUTH_ALLOWED_RETURN_ORIGINS).toBe(
        'https://web.example.com,https://admin.example.com',
      );
      expect(value.OAUTH_STATE_TTL_SEC).toBe(300);
      expect(value.GOOGLE_OAUTH_CLIENT_ID).toBe('google-client-id.apps.googleusercontent.com');
      expect(value.GOOGLE_OAUTH_REDIRECT_URI).toBe(
        'https://api.example.com/v1/auth/oauth/google/callback',
      );
      expect(value.GCS_BUCKET).toBe('singruler-prod');
      expect(value.STORAGE_ENDPOINT).toBe('http://fake-gcs:4443');
      expect(value.STORAGE_PUBLIC_ENDPOINT).toBe('http://localhost:4443');
      expect(value.ANALYSIS_STREAM).toBe('analysis:custom');
      expect(value.ANALYSIS_DLQ_STREAM).toBe('analysis:custom-dlq');
      expect(value.FEEDBACK_STREAM).toBe('feedback:custom');
      expect(value.FEEDBACK_DLQ_STREAM).toBe('feedback:custom-dlq');
      expect(value.RAG_ADMIN_EMAILS).toBe('admin@example.com,ops@example.com');
    });

    it('defaults OAuth return origins to the configured web origin', () => {
      const { value, error } = validationSchema.validate({
        ...requiredValues,
        WEB_ORIGIN: 'https://web.example.com,https://admin.example.com',
      });

      expect(error).toBeUndefined();
      expect(value.OAUTH_ALLOWED_RETURN_ORIGINS).toBe(
        'https://web.example.com,https://admin.example.com',
      );
    });
  });

  describe('invalid inputs', () => {
    it.each([
      ['NODE_ENV', 'staging', '"NODE_ENV" must be one of'],
      ['APP_PORT', 99999, '"APP_PORT" must be a valid port'],
      ['APP_PORT', -1, '"APP_PORT" must be a valid port'],
      ['LOG_LEVEL', 'verbose', '"LOG_LEVEL" must be one of'],
      ['LOKI_HOST', 'not-a-uri', '"LOKI_HOST" must be a valid uri'],
      ['LOKI_HOST', 'ftp://loki.local', '"LOKI_HOST" must be a valid uri'],
      ['LOKI_HOST_PORT', 70000, '"LOKI_HOST_PORT" must be a valid port'],
      ['THROTTLE_TTL', -1, '"THROTTLE_TTL" must be a positive number'],
      ['THROTTLE_TTL', 3.5, '"THROTTLE_TTL" must be an integer'],
      ['THROTTLE_LIMIT', 0, '"THROTTLE_LIMIT" must be a positive number'],
      ['THROTTLE_TTL_UPLOAD', 0, '"THROTTLE_TTL_UPLOAD" must be a positive number'],
      ['THROTTLE_LIMIT_UPLOAD', 0, '"THROTTLE_LIMIT_UPLOAD" must be a positive number'],
      [
        'HEALTH_MEMORY_HEAP_THRESHOLD',
        -100,
        '"HEALTH_MEMORY_HEAP_THRESHOLD" must be a positive number',
      ],
      ['REDIS_HOST', '!!!invalid', '"REDIS_HOST" must be a valid hostname'],
      ['REDIS_PORT', 70000, '"REDIS_PORT" must be a valid port'],
      ['REDIS_DB', -1, '"REDIS_DB" must be greater than or equal to 0'],
      ['SESSION_REDIS_HOST', '!!!invalid', '"SESSION_REDIS_HOST" must be a valid hostname'],
      ['SESSION_REDIS_PORT', 70000, '"SESSION_REDIS_PORT" must be a valid port'],
      ['SESSION_REDIS_HOST_PORT', 70000, '"SESSION_REDIS_HOST_PORT" must be a valid port'],
      ['CACHE_TTL', 0, '"CACHE_TTL" must be a positive number'],
      ['DB_TYPE', 'mariadb', '"DB_TYPE" must be one of'],
      ['DB_HOST', '!!!invalid', '"DB_HOST" must be a valid hostname'],
      ['DOCKER_DB_HOST', '!!!invalid', '"DOCKER_DB_HOST" must be a valid hostname'],
      ['DB_PORT', 99999, '"DB_PORT" must be a valid port'],
      ['POSTGRES_HOST_PORT', 99999, '"POSTGRES_HOST_PORT" must be a valid port'],
      ['JWT_ACCESS_SECRET', 'short', '"JWT_ACCESS_SECRET" length must be at least'],
      ['JWT_REFRESH_TTL_DAYS', 0, '"JWT_REFRESH_TTL_DAYS" must be a positive number'],
      ['COOKIE_SAMESITE', 'strict', '"COOKIE_SAMESITE" must be one of'],
      ['WEB_ORIGIN', 'not-a-url', '"WEB_ORIGIN" must be a valid uri'],
      ['WEB_ORIGIN', 'https://web.example.com/app', '"WEB_ORIGIN" must be a browser origin'],
      [
        'OAUTH_ALLOWED_RETURN_ORIGINS',
        'https://web.example.com/app',
        'browser origins without path',
      ],
      ['OAUTH_STATE_TTL_SEC', 0, '"OAUTH_STATE_TTL_SEC" must be a positive number'],
      ['GOOGLE_OAUTH_REDIRECT_URI', 'not-a-url', '"GOOGLE_OAUTH_REDIRECT_URI" must be a valid uri'],
      ['STORAGE_PROVIDER', 'filesystem', '"STORAGE_PROVIDER" must be'],
      ['STORAGE_ENDPOINT', 'not-a-url', '"STORAGE_ENDPOINT" must be a valid uri'],
      ['STORAGE_PUBLIC_ENDPOINT', 'not-a-url', '"STORAGE_PUBLIC_ENDPOINT" must be a valid uri'],
      ['SIGNED_URL_TTL_SEC', 0, '"SIGNED_URL_TTL_SEC" must be a positive number'],
      ['GRAFANA_HOST_PORT', 99999, '"GRAFANA_HOST_PORT" must be a valid port'],
    ])('rejects %s = %s', (key, input, expectedMessage) => {
      const payload = {
        ...requiredValues,
        [key]: input,
      };
      const { error } = validationSchema.validate(payload);

      expect(error).toBeDefined();
      expect(error!.details[0].message).toContain(expectedMessage);
    });
  });

  describe('boolean coercion', () => {
    it.each([
      ['LOG_LOKI_ENABLED', 'true', true],
      ['LOG_LOKI_ENABLED', 'false', false],
      ['LOG_STDOUT_ENABLED', 'true', true],
      ['LOG_STDOUT_ENABLED', 'false', false],
      ['REDIS_ENABLED', 'true', true],
      ['REDIS_ENABLED', 'false', false],
      ['SESSION_REDIS_ENABLED', 'true', true],
      ['SESSION_REDIS_ENABLED', 'false', false],
      ['BULLMQ_ENABLED', 'true', true],
      ['BULLMQ_ENABLED', 'false', false],
      ['PROMETHEUS_ENABLED', 'true', true],
      ['PROMETHEUS_ENABLED', 'false', false],
      ['DB_LOGGING', 'true', true],
      ['DB_LOGGING', 'false', false],
      ['COOKIE_SECURE', 'true', true],
      ['COOKIE_SECURE', 'false', false],
    ])('coerces %s = "%s" to %s', (key, input, expected) => {
      const { value, error } = validationSchema.validate({
        ...requiredValues,
        [key]: input,
      });

      expect(error).toBeUndefined();
      expect(value[key]).toBe(expected);
    });
  });

  describe('cross-field validation', () => {
    it('requires secure cookies when SameSite=None is configured', () => {
      const { error } = validationSchema.validate({
        ...requiredValues,
        COOKIE_SAMESITE: 'none',
        COOKIE_SECURE: false,
      });

      expect(error).toBeDefined();
      expect(error!.details[0].message).toContain(
        '"COOKIE_SECURE" must be true when "COOKIE_SAMESITE" is none',
      );
    });

    it('defaults to secure refresh cookies in production', () => {
      const { value, error } = validationSchema.validate({
        ...requiredValues,
        NODE_ENV: 'production',
      });

      expect(error).toBeUndefined();
      expect(value.COOKIE_SECURE).toBe(true);
    });

    it('rejects insecure refresh cookies in production', () => {
      const { error } = validationSchema.validate({
        ...requiredValues,
        COOKIE_SECURE: false,
        NODE_ENV: 'production',
      });

      expect(error).toBeDefined();
      expect(error!.details[0].message).toContain(
        '"COOKIE_SECURE" must be true when "NODE_ENV" is production',
      );
    });
  });
});
