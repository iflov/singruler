import * as Joi from 'joi';

const cookieSecureSchema = Joi.boolean().truthy('true').falsy('false');
const browserOriginListSchema = Joi.string().custom((value: string, helpers: Joi.CustomHelpers) => {
  for (const origin of value.split(',')) {
    const trimmed = origin.trim();
    const { error } = Joi.string()
      .uri({ scheme: ['http', 'https'] })
      .validate(trimmed);

    if (error !== undefined) {
      return helpers.error('string.uri');
    }

    const parsed = new URL(trimmed);
    const hasPathOrQuery =
      parsed.pathname !== '/' || parsed.search.length > 0 || parsed.hash.length > 0;

    if (hasPathOrQuery || parsed.origin !== trimmed.replace(/\/$/, '')) {
      return helpers.message({
        custom: 'origin list entries must be browser origins without path',
      });
    }
  }

  return value;
});

export const validationSchema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'production', 'test').default('development'),
  APP_NAME: Joi.string().default('barebones'),
  APP_PORT: Joi.number().port().default(3000),
  APP_SWAGGER_PATH: Joi.string().default('docs'),
  APP_SWAGGER_TITLE: Joi.string().default('Barebones API'),
  APP_SWAGGER_DESCRIPTION: Joi.string().default('Reusable NestJS product scaffold'),
  LOG_LEVEL: Joi.string().valid('trace', 'debug', 'info', 'warn', 'error', 'fatal').default('info'),
  LOG_LOKI_ENABLED: Joi.boolean().truthy('true').falsy('false').default(false),
  LOG_STDOUT_ENABLED: Joi.boolean().truthy('true').falsy('false').default(true),
  LOKI_HOST: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .default('http://localhost:3100'),
  DOCKER_LOKI_HOST: Joi.string().default('http://localhost:3100'),
  LOKI_HOST_PORT: Joi.number().port().default(3100),
  THROTTLE_TTL: Joi.number().integer().positive().default(60_000),
  THROTTLE_LIMIT: Joi.number().integer().positive().default(100),
  THROTTLE_TTL_UPLOAD: Joi.number().integer().positive().default(60_000),
  THROTTLE_LIMIT_UPLOAD: Joi.number().integer().positive().default(10),
  HEALTH_MEMORY_HEAP_THRESHOLD: Joi.number().integer().positive().default(536_870_912),
  REDIS_ENABLED: Joi.boolean().truthy('true').falsy('false').default(true),
  REDIS_HOST: Joi.string().hostname().default('localhost'),
  DOCKER_REDIS_HOST: Joi.string().default('redis'),
  REDIS_PORT: Joi.number().port().default(6379),
  REDIS_HOST_PORT: Joi.number().port().default(6379),
  REDIS_PASSWORD: Joi.string().allow('').default(''),
  REDIS_DB: Joi.number().integer().min(0).default(0),
  REDIS_KEY_PREFIX: Joi.string().allow('').default(''),
  SESSION_REDIS_ENABLED: Joi.boolean().truthy('true').falsy('false').default(true),
  SESSION_REDIS_HOST: Joi.string().hostname().default('localhost'),
  DOCKER_SESSION_REDIS_HOST: Joi.string().default('redis-session'),
  SESSION_REDIS_PORT: Joi.number().port().default(6379),
  SESSION_REDIS_HOST_PORT: Joi.number().port().default(6380),
  SESSION_REDIS_PASSWORD: Joi.string().allow('').default(''),
  SESSION_REDIS_KEY_PREFIX: Joi.string().default('sess:'),
  CACHE_TTL: Joi.number().integer().positive().default(60_000),
  BULLMQ_ENABLED: Joi.boolean().truthy('true').falsy('false').default(true),
  BULLMQ_PREFIX: Joi.string().default('app'),
  PROMETHEUS_ENABLED: Joi.boolean().truthy('true').falsy('false').default(true),
  PROMETHEUS_HOST_PORT: Joi.number().port().default(9090),
  DB_TYPE: Joi.string().valid('postgres', 'sqljs').default('postgres'),
  DB_HOST: Joi.string().hostname().default('localhost'),
  DOCKER_DB_HOST: Joi.string().hostname().default('postgres'),
  DB_PORT: Joi.number().port().default(5432),
  POSTGRES_HOST_PORT: Joi.number().port().default(5432),
  DB_USERNAME: Joi.string().default('app'),
  DB_PASSWORD: Joi.string().allow('').default('app'),
  DB_DATABASE: Joi.string().default('app'),
  DB_LOGGING: Joi.boolean().truthy('true').falsy('false').default(false),
  JWT_ACCESS_SECRET: Joi.string().min(32).required(),
  JWT_ACCESS_TTL: Joi.string().default('900s'),
  JWT_REFRESH_TTL_DAYS: Joi.number().integer().positive().default(14),
  REFRESH_COOKIE_NAME: Joi.string().default('rt'),
  COOKIE_SAMESITE: Joi.string().valid('lax', 'none').default('lax'),
  COOKIE_SECURE: cookieSecureSchema.when('NODE_ENV', {
    is: 'production',
    otherwise: cookieSecureSchema.default(false),
    then: cookieSecureSchema.default(true),
  }),
  WEB_ORIGIN: browserOriginListSchema
    .messages({ custom: '"WEB_ORIGIN" must be a browser origin without path' })
    .default('http://localhost:3002'),
  OAUTH_ALLOWED_RETURN_ORIGINS: browserOriginListSchema
    .messages({
      custom: '"OAUTH_ALLOWED_RETURN_ORIGINS" must contain browser origins without path',
    })
    .optional(),
  OAUTH_STATE_TTL_SEC: Joi.number().integer().positive().default(600),
  GOOGLE_OAUTH_CLIENT_ID: Joi.string().allow('').default(''),
  GOOGLE_OAUTH_CLIENT_SECRET: Joi.string().allow('').default(''),
  GOOGLE_OAUTH_REDIRECT_URI: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .default('http://localhost:3000/v1/auth/oauth/google/callback'),
  GCS_BUCKET: Joi.string().default('singruler-local'),
  GCS_PROJECT_ID: Joi.string().default('singruler-local'),
  STORAGE_PROVIDER: Joi.string().valid('gcs').default('gcs'),
  STORAGE_ENDPOINT: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .default(''),
  STORAGE_PUBLIC_ENDPOINT: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .default(''),
  SIGNED_URL_TTL_SEC: Joi.number().integer().positive().default(900),
  MAX_AUDIO_UPLOAD_BYTES: Joi.number()
    .integer()
    .positive()
    .default(50 * 1024 * 1024),
  ANALYSIS_STREAM: Joi.string().default('analysis:jobs'),
  ANALYSIS_DLQ_STREAM: Joi.string().default('analysis:dlq'),
  ANALYSIS_GROUP: Joi.string().default('audio-workers'),
  FEEDBACK_STREAM: Joi.string().default('feedback:jobs'),
  FEEDBACK_DLQ_STREAM: Joi.string().default('feedback:dlq'),
  FEEDBACK_GROUP: Joi.string().default('rag-workers'),
  RAG_ADMIN_EMAILS: Joi.string().allow('').default(''),
  GOOGLE_APPLICATION_CREDENTIALS: Joi.string().allow(''),
  GRAFANA_HOST_PORT: Joi.number().port().default(3001),
  GRAFANA_ADMIN_USER: Joi.string(),
  GRAFANA_ADMIN_PASSWORD: Joi.string(),
}).custom((value: Record<string, unknown>, helpers: Joi.CustomHelpers) => {
  if (typeof value.OAUTH_ALLOWED_RETURN_ORIGINS !== 'string') {
    value.OAUTH_ALLOWED_RETURN_ORIGINS = value.WEB_ORIGIN;
  }

  if (value.NODE_ENV === 'production' && value.COOKIE_SECURE !== true) {
    return helpers.message({
      custom: '"COOKIE_SECURE" must be true when "NODE_ENV" is production',
    });
  }

  if (value.COOKIE_SAMESITE === 'none' && value.COOKIE_SECURE !== true) {
    return helpers.message({
      custom: '"COOKIE_SECURE" must be true when "COOKIE_SAMESITE" is none',
    });
  }

  return value;
});
