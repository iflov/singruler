import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import Redis from 'ioredis';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import {
  OAUTH_PROVIDER,
  type OAuthAuthorizationUrlArgs,
  type OAuthCodeExchangeArgs,
  type OAuthIdTokenVerificationArgs,
  type OAuthProfile,
  type OAuthProvider,
} from '../src/auth/oauth/oauth-provider.port';
import { AddSessionDetails1782379900000 } from '../src/database/migrations/1782379900000-AddSessionDetails';

interface HeaderResponse {
  headers: Record<string, string | string[] | undefined>;
}

interface AuthSession {
  accessToken: string;
  userId: string;
}

class FakeOAuthProvider implements OAuthProvider {
  private readonly profilesByCode = new Map<string, OAuthProfile>();

  lastAuthorizationArgs: OAuthAuthorizationUrlArgs | null = null;

  buildAuthorizationUrl(args: OAuthAuthorizationUrlArgs): string {
    this.lastAuthorizationArgs = args;
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.searchParams.set('client_id', 'fake-client-id');
    url.searchParams.set('redirect_uri', args.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'openid email profile');
    url.searchParams.set('state', args.state);
    url.searchParams.set('code_challenge', args.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('nonce', args.nonce);

    return url.toString();
  }

  exchangeCode(args: OAuthCodeExchangeArgs): Promise<{ idToken: string }> {
    return Promise.resolve({ idToken: `id-token:${args.code}` });
  }

  verifyAndExtract(args: OAuthIdTokenVerificationArgs): Promise<OAuthProfile> {
    const profile = this.profilesByCode.get(args.idToken.replace('id-token:', ''));

    if (profile === undefined) {
      return Promise.reject(new Error(`No fake OAuth profile for ${args.idToken}`));
    }

    return Promise.resolve(profile);
  }

  reset(): void {
    this.lastAuthorizationArgs = null;
    this.profilesByCode.clear();
  }

  setProfileForCode(code: string, profile: OAuthProfile): void {
    this.profilesByCode.set(code, profile);
  }
}

const analysisStream = process.env.ANALYSIS_STREAM ?? `analysis:jobs:e2e:${process.pid}`;
const analysisGroup = process.env.ANALYSIS_GROUP ?? `audio-workers-e2e-${process.pid}`;
const analysisDlq = `analysis:dlq:e2e:${process.pid}`;
const feedbackStream = process.env.FEEDBACK_STREAM ?? `feedback:jobs:e2e:${process.pid}`;
const ragAdminEmail = 'feedback-admin@example.com';
process.env.ANALYSIS_STREAM = analysisStream;
process.env.ANALYSIS_GROUP = analysisGroup;
process.env.FEEDBACK_STREAM = feedbackStream;
const fakeGcsEndpoint = process.env.STORAGE_PUBLIC_ENDPOINT ?? 'http://localhost:4443';
const fakeGcsBucket = process.env.GCS_BUCKET ?? 'singruler-test';

jest.setTimeout(90_000);

function getRefreshCookiePair(response: HeaderResponse): string {
  const setCookie = response.headers['set-cookie'];
  const cookies = Array.isArray(setCookie) ? setCookie : setCookie === undefined ? [] : [setCookie];
  const refreshCookie = cookies.find((cookie) => cookie.startsWith('rt='));

  if (refreshCookie === undefined) {
    throw new Error('Refresh cookie was not set');
  }

  return refreshCookie.split(';')[0] ?? refreshCookie;
}

function createSineWavBuffer(
  durationS = 1,
  sampleRate = 16_000,
  frequencyAt: (second: number) => number = () => 440,
): Buffer {
  const sampleCount = Math.floor(durationS * sampleRate);
  const dataSize = sampleCount * 2;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  let phase = 0;
  for (let index = 0; index < sampleCount; index += 1) {
    const sample = Math.sin(phase) * 0.5;
    phase += (2 * Math.PI * frequencyAt(index / sampleRate)) / sampleRate;
    buffer.writeInt16LE(Math.round(sample * 32767), 44 + index * 2);
  }

  return buffer;
}

function resolvePythonBin(): string {
  const venvPython = join(process.cwd(), '.venv-worker-audio', 'bin', 'python');
  return existsSync(venvPython) ? venvPython : 'python3';
}

function parseStreamFields(fields: string[]): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (let index = 0; index < fields.length; index += 2) {
    const key = fields[index];
    const value = fields[index + 1];
    if (key !== undefined && value !== undefined) {
      parsed[key] = value;
    }
  }
  return parsed;
}

async function waitForStreamLength(
  redis: Redis,
  stream: string,
  expectedLength: number,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await redis.xlen(stream)) === expectedLength) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  throw new Error(`Timed out waiting for ${stream} length to become ${expectedLength}`);
}

const testEmbedding = Array.from({ length: 1024 }, (_, index) => (index === 0 ? 1 : 0));

function runWorkerOnce(
  env: NodeJS.ProcessEnv = {},
  name: 'audio' | 'rag' = 'audio',
): Promise<{ code: number | null; output: string }> {
  const worker = spawn(resolvePythonBin(), ['-m', `worker_${name}`], {
    cwd: join(process.cwd(), `worker-${name}`),
    env: {
      ...process.env,
      ANALYSIS_DLQ_STREAM: analysisDlq,
      ANALYSIS_GROUP: analysisGroup,
      ANALYSIS_STREAM: analysisStream,
      GCS_BUCKET: fakeGcsBucket,
      PG_DSN: 'postgresql://app:app@127.0.0.1:5432/app',
      PYTHONPATH: join(process.cwd(), `worker-${name}`),
      REDIS_URL: 'redis://127.0.0.1:6379/0',
      STORAGE_ENDPOINT: fakeGcsEndpoint,
      STORAGE_PUBLIC_ENDPOINT: fakeGcsEndpoint,
      WORKER_BLOCK_MS: '15000',
      WORKER_METRICS_PORT: '0',
      WORKER_ONCE: 'true',
      ...env,
    },
  });

  let output = '';
  worker.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  worker.stderr.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      worker.kill('SIGTERM');
      reject(new Error(`worker-${name} timed out. Output:\n${output}`));
    }, 75_000);

    worker.on('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    worker.on('close', (code) => {
      clearTimeout(timeout);
      resolve({ code, output });
    });
  });
}

async function ensureFakeGcsBucket(): Promise<void> {
  const bucketUrl = `${fakeGcsEndpoint}/storage/v1/b/${fakeGcsBucket}`;
  const existing = await fetch(bucketUrl);

  if (existing.ok) {
    return;
  }

  const created = await fetch(`${fakeGcsEndpoint}/storage/v1/b?project=${fakeGcsBucket}`, {
    body: JSON.stringify({ name: fakeGcsBucket }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });

  if (!created.ok && created.status !== 409) {
    throw new Error(`Failed to create fake-gcs bucket: ${created.status} ${await created.text()}`);
  }
}

describe('AppController (e2e)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let dataSource: DataSource;
  let fakeOAuthProvider: FakeOAuthProvider;
  let redis: Redis;
  let sessionRedis: Redis;

  beforeAll(async () => {
    await ensureFakeGcsBucket();
    redis = new Redis('redis://127.0.0.1:6379/0', {
      enableReadyCheck: false,
      lazyConnect: true,
      maxRetriesPerRequest: 1,
    });
    await redis.connect();
    await redis.del(analysisStream);
    await redis.del(feedbackStream);
    sessionRedis = new Redis('redis://127.0.0.1:6380/0', {
      enableReadyCheck: false,
      lazyConnect: true,
      maxRetriesPerRequest: 1,
    });
    await sessionRedis.connect();

    fakeOAuthProvider = new FakeOAuthProvider();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(OAUTH_PROVIDER)
      .useValue(fakeOAuthProvider)
      .compile();

    app = moduleRef.createNestApplication();
    configureHttpApp(app);
    await app.init();
    dataSource = app.get(DataSource);
    await dataSource.runMigrations();
    await dataSource.query(
      [
        'TRUNCATE TABLE',
        'feedback_citations, feedback, kb_chunks, kb_documents,',
        'weakness_flags, session_metrics, sessions, oauth_identities,',
        'auth_events, token_families, users',
        'RESTART IDENTITY CASCADE',
      ].join(' '),
    );
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  afterAll(async () => {
    if (redis !== undefined) {
      await redis.quit();
    }
    if (sessionRedis !== undefined) {
      await sessionRedis.quit();
    }
    if (app !== undefined) {
      await app.close();
    }
  });

  beforeEach(async () => {
    fakeOAuthProvider.reset();
    await sessionRedis.flushdb();
  });

  async function queryRows<T extends Record<string, unknown>>(
    sql: string,
    parameters?: unknown[],
  ): Promise<T[]> {
    const rows: unknown = await dataSource.query(sql, parameters);

    return rows as T[];
  }

  async function registerAndLogin(emailPrefix: string): Promise<AuthSession> {
    const email = `${emailPrefix}-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`;
    return registerAndLoginEmail(email);
  }

  async function registerAndLoginEmail(email: string): Promise<AuthSession> {
    const agent = request.agent(baseUrl);
    const password = 'correct-horse-battery-staple';

    await agent.post('/v1/auth/register').send({ email, password }).expect(201);
    const loginResponse = await agent.post('/v1/auth/login').send({ email, password }).expect(200);

    return {
      accessToken: loginResponse.body.data.accessToken as string,
      userId: loginResponse.body.data.user.id as string,
    };
  }

  async function seedAnalyzedSession(values: {
    analyzerVersion?: string;
    createdAt: Date;
    durationS?: number;
    dynamicRangeSource?: { f0MaxHz: number; f0MinHz: number };
    longestSustainS?: number;
    pitchStabilityCents?: number;
    songTitle?: string;
    userId: string;
    voicedFrameCount?: number;
    voicedRatio?: number;
  }): Promise<string> {
    const sessionId = randomUUID();
    const metricId = randomUUID();
    const f0MinHz = values.dynamicRangeSource?.f0MinHz ?? 430;
    const f0MaxHz = values.dynamicRangeSource?.f0MaxHz ?? 450;

    await dataSource.query(
      `
        INSERT INTO sessions (
          id, user_id, object_key, original_filename, content_type, status, created_at, updated_at,
          song_title
        )
        VALUES ($1, $2, $3, 'seed.wav', 'audio/wav', 'analyzed', $4, $4, $5)
      `,
      [
        sessionId,
        values.userId,
        `users/${values.userId}/sessions/${sessionId}/seed.wav`,
        values.createdAt,
        values.songTitle ?? null,
      ],
    );
    await dataSource.query(
      `
        INSERT INTO session_metrics (
          id,
          session_id,
          duration_s,
          voiced_ratio,
          pitch_stability_cents,
          f0_min_hz,
          f0_max_hz,
          longest_sustain_s,
          voiced_frame_count,
          analyzer_version,
          created_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      `,
      [
        metricId,
        sessionId,
        values.durationS ?? 3,
        values.voicedRatio ?? 0.95,
        values.pitchStabilityCents ?? 1,
        f0MinHz,
        f0MaxHz,
        values.longestSustainS ?? 2.5,
        values.voicedFrameCount ?? 120,
        values.analyzerVersion ?? 'pyin-1',
        values.createdAt,
      ],
    );

    return sessionId;
  }

  async function ensureAnalysisGroup(): Promise<void> {
    try {
      await redis.xgroup('CREATE', analysisStream, analysisGroup, '$', 'MKSTREAM');
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('BUSYGROUP')) {
        throw error;
      }
    }
  }

  it('GET /v1/system/health returns the standardized envelope', async () => {
    const response = await request(baseUrl).get('/v1/system/health').expect(200);

    expect(response.body.code).toBe(200);
    expect(response.body.message).toBe('ok');
    expect(response.body.data.status).toBe('ok');
  });

  it('GET /v1/system/metrics returns raw prometheus metrics text', async () => {
    const response = await request(baseUrl).get('/v1/system/metrics').expect(200);

    expect(response.headers['content-type']).toContain('text/plain');
    expect(response.text).toContain('app_app_up');
    expect(response.text).toContain('app_http_request_duration_seconds_bucket');
    expect(response.text).toContain('app_http_active_requests');
    expect(response.text).toContain('app_health_check_status{indicator="database"}');
  });

  it('responds to credentialed CORS preflight for the configured web origin', async () => {
    const response = await request(baseUrl)
      .options('/v1/auth/refresh')
      .set('Origin', 'http://localhost:3002')
      .set('Access-Control-Request-Method', 'POST')
      .expect(204);

    expect(response.headers['access-control-allow-origin']).toBe('http://localhost:3002');
    expect(response.headers['access-control-allow-credentials']).toBe('true');
  });

  it('registers, logs in, reads /v1/me, refreshes, detects old refresh reuse, and logs out', async () => {
    const agent = request.agent(baseUrl);
    const email = `e2e-${Date.now()}@example.com`;
    const password = 'correct-horse-battery-staple';

    const registerResponse = await agent
      .post('/v1/auth/register')
      .send({ email, password })
      .expect(201);

    expect(registerResponse.body).toMatchObject({
      code: 201,
      data: {
        user: {
          email,
        },
      },
      message: 'ok',
    });

    const crossSiteLoginResponse = await request(baseUrl)
      .post('/v1/auth/login')
      .set('Origin', 'https://evil.example.com')
      .send({ email, password })
      .expect(403);

    expect(crossSiteLoginResponse.body).toMatchObject({
      code: 403,
      data: null,
    });

    const loginResponse = await agent.post('/v1/auth/login').send({ email, password }).expect(200);
    const firstRefreshCookie = getRefreshCookiePair(loginResponse);
    const accessToken = loginResponse.body.data.accessToken as string;
    const loginSetCookie = loginResponse.headers['set-cookie'];
    const loginCookies = Array.isArray(loginSetCookie)
      ? loginSetCookie
      : loginSetCookie === undefined
        ? []
        : [loginSetCookie];
    const refreshCookie = loginCookies.find((cookie) => cookie.startsWith('rt='));

    expect(loginResponse.body).toMatchObject({
      code: 200,
      data: {
        user: {
          email,
        },
      },
      message: 'ok',
    });
    expect(typeof accessToken).toBe('string');
    expect(refreshCookie).toContain('HttpOnly');
    expect(refreshCookie).toContain('SameSite=Lax');
    expect(refreshCookie).not.toContain('Secure');

    const crossSiteRefreshResponse = await request(baseUrl)
      .post('/v1/auth/refresh')
      .set('Cookie', firstRefreshCookie)
      .set('Origin', 'https://evil.example.com')
      .expect(403);

    expect(crossSiteRefreshResponse.body).toMatchObject({
      code: 403,
      data: null,
    });

    const meResponse = await request(baseUrl)
      .get('/v1/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    expect(meResponse.body).toMatchObject({
      code: 200,
      data: {
        user: {
          email,
        },
      },
      message: 'ok',
    });

    const refreshResponse = await agent.post('/v1/auth/refresh').expect(200);
    const secondRefreshCookie = getRefreshCookiePair(refreshResponse);

    expect(secondRefreshCookie).not.toBe(firstRefreshCookie);
    expect(refreshResponse.body.code).toBe(200);
    expect(typeof refreshResponse.body.data.accessToken).toBe('string');

    const reuseResponse = await request(baseUrl)
      .post('/v1/auth/refresh')
      .set('Cookie', firstRefreshCookie)
      .expect(401);

    expect(reuseResponse.body).toMatchObject({
      code: 401,
      data: null,
    });

    const logoutResponse = await agent.post('/v1/auth/logout').expect(200);

    expect(logoutResponse.body).toMatchObject({
      code: 200,
      data: {
        loggedOut: true,
      },
      message: 'ok',
    });

    const postLogoutRefreshResponse = await agent.post('/v1/auth/refresh').expect(401);

    expect(postLogoutRefreshResponse.body).toMatchObject({
      code: 401,
      data: null,
    });
  });

  it('starts Google OAuth with a standardized JSON envelope and PKCE S256 authorize URL', async () => {
    const response = await request(baseUrl)
      .post('/v1/auth/oauth/google')
      .send({ returnTo: 'http://localhost:3002/sessions?from=oauth' })
      .expect(200);

    expect(response.body).toMatchObject({
      code: 200,
      data: {
        authorizeUrl: expect.any(String),
      },
      message: 'ok',
    });

    const authorizeUrl = new URL(response.body.data.authorizeUrl as string);

    expect(authorizeUrl.origin).toBe('https://accounts.google.com');
    expect(authorizeUrl.searchParams.get('response_type')).toBe('code');
    expect(authorizeUrl.searchParams.get('scope')).toBe('openid email profile');
    expect(authorizeUrl.searchParams.get('state')).toEqual(expect.any(String));
    expect(authorizeUrl.searchParams.get('code_challenge')).toEqual(expect.any(String));
    expect(authorizeUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorizeUrl.searchParams.get('nonce')).toEqual(expect.any(String));
    expect(fakeOAuthProvider.lastAuthorizationArgs).toMatchObject({
      redirectUri: 'http://localhost:3000/v1/auth/oauth/google/callback',
      state: authorizeUrl.searchParams.get('state'),
    });
  });

  it('completes Google OAuth callback with refresh cookie, refreshes access, and detects refresh reuse', async () => {
    const email = `oauth-new-${Date.now()}@example.com`;
    const returnTo = 'http://localhost:3002/trends?from=oauth';
    fakeOAuthProvider.setProfileForCode('valid-oauth-code', {
      email,
      emailVerified: true,
      providerUserId: `google-sub-${Date.now()}`,
    });
    const startResponse = await request(baseUrl)
      .post('/v1/auth/oauth/google')
      .send({ returnTo })
      .expect(200);
    const state = new URL(startResponse.body.data.authorizeUrl as string).searchParams.get('state');

    const callbackResponse = await request(baseUrl)
      .get('/v1/auth/oauth/google/callback')
      .query({ code: 'valid-oauth-code', state })
      .expect(302);
    const firstRefreshCookie = getRefreshCookiePair(callbackResponse);

    expect(callbackResponse.headers.location).toBe(returnTo);
    expect(callbackResponse.text).not.toContain('access');
    expect(firstRefreshCookie).toEqual(expect.stringContaining('rt='));
    const setCookie = callbackResponse.headers['set-cookie'];
    const cookies = Array.isArray(setCookie)
      ? setCookie
      : setCookie === undefined
        ? []
        : [setCookie];
    const refreshCookie = cookies.find((cookie) => cookie.startsWith('rt='));
    expect(refreshCookie).toContain('HttpOnly');
    expect(refreshCookie).toContain('SameSite=Lax');
    expect(refreshCookie).not.toContain('Secure');

    const refreshResponse = await request(baseUrl)
      .post('/v1/auth/refresh')
      .set('Cookie', firstRefreshCookie)
      .expect(200);
    const userId = refreshResponse.body.data.user.id as string;
    const secondRefreshCookie = getRefreshCookiePair(refreshResponse);

    expect(refreshResponse.body).toMatchObject({
      code: 200,
      data: {
        accessToken: expect.any(String),
        user: {
          email,
        },
      },
      message: 'ok',
    });
    expect(secondRefreshCookie).not.toBe(firstRefreshCookie);

    const reuseResponse = await request(baseUrl)
      .post('/v1/auth/refresh')
      .set('Cookie', firstRefreshCookie)
      .expect(401);

    expect(reuseResponse.body).toMatchObject({
      code: 401,
      data: null,
    });

    const identities = await queryRows<{
      provider: string;
      provider_user_id: string;
      user_id: string;
    }>('SELECT provider, provider_user_id, user_id FROM oauth_identities WHERE user_id = $1', [
      userId,
    ]);
    const eventTypes = await queryRows<{ type: string }>(
      'SELECT type FROM auth_events WHERE user_id = $1 ORDER BY created_at ASC',
      [userId],
    );
    const tokenFamilies = await queryRows<{ revoke_reason: string | null }>(
      'SELECT revoke_reason FROM token_families WHERE user_id = $1',
      [userId],
    );

    expect(identities).toEqual([
      {
        provider: 'google',
        provider_user_id: expect.stringContaining('google-sub-'),
        user_id: userId,
      },
    ]);
    expect(eventTypes.map((event) => event.type)).toEqual(
      expect.arrayContaining(['register', 'oauth_login', 'rotate', 'revoke']),
    );
    expect(tokenFamilies).toContainEqual({ revoke_reason: 'refresh_reuse' });
  });

  it('rejects forged or replayed OAuth state before issuing tokens', async () => {
    const before = await queryRows<{ identities: number; users: number }>(
      'SELECT (SELECT count(*)::int FROM users) AS users, (SELECT count(*)::int FROM oauth_identities) AS identities',
    );
    fakeOAuthProvider.setProfileForCode('forged-code', {
      email: `forged-${Date.now()}@example.com`,
      emailVerified: true,
      providerUserId: `forged-sub-${Date.now()}`,
    });

    const forgedResponse = await request(baseUrl)
      .get('/v1/auth/oauth/google/callback')
      .query({ code: 'forged-code', state: 'not-a-real-state' })
      .expect(401);
    const afterForged = await queryRows<{ identities: number; users: number }>(
      'SELECT (SELECT count(*)::int FROM users) AS users, (SELECT count(*)::int FROM oauth_identities) AS identities',
    );

    expect(forgedResponse.body).toMatchObject({
      code: 401,
      data: null,
    });
    expect(afterForged[0]).toEqual(before[0]);

    const startResponse = await request(baseUrl).post('/v1/auth/oauth/google').send({}).expect(200);
    const state = new URL(startResponse.body.data.authorizeUrl as string).searchParams.get('state');
    fakeOAuthProvider.setProfileForCode('single-use-code', {
      email: `single-use-${Date.now()}@example.com`,
      emailVerified: true,
      providerUserId: `single-use-sub-${Date.now()}`,
    });

    await request(baseUrl)
      .get('/v1/auth/oauth/google/callback')
      .query({ code: 'single-use-code', state })
      .expect(302);
    await request(baseUrl)
      .get('/v1/auth/oauth/google/callback')
      .query({ code: 'single-use-code', state })
      .expect(401);
  });

  it('links verified Google email collisions to the existing user and rejects unverified emails', async () => {
    const agent = request.agent(baseUrl);
    const email = `oauth-collision-${Date.now()}@example.com`;
    await agent
      .post('/v1/auth/register')
      .send({ email, password: 'correct-horse-battery-staple' })
      .expect(201);
    const existingUsers = await queryRows<{ id: string }>('SELECT id FROM users WHERE email = $1', [
      email,
    ]);

    fakeOAuthProvider.setProfileForCode('collision-code', {
      email,
      emailVerified: true,
      providerUserId: `collision-sub-${Date.now()}`,
    });
    const startResponse = await request(baseUrl).post('/v1/auth/oauth/google').send({}).expect(200);
    const state = new URL(startResponse.body.data.authorizeUrl as string).searchParams.get('state');

    await request(baseUrl)
      .get('/v1/auth/oauth/google/callback')
      .query({ code: 'collision-code', state })
      .expect(302);

    const usersWithEmail = await queryRows<{ id: string }>(
      'SELECT id FROM users WHERE email = $1',
      [email],
    );
    const linkedIdentities = await queryRows<{ user_id: string }>(
      'SELECT user_id FROM oauth_identities WHERE provider = $1 AND provider_user_id LIKE $2',
      ['google', 'collision-sub-%'],
    );

    expect(usersWithEmail).toEqual(existingUsers);
    expect(linkedIdentities).toEqual([{ user_id: existingUsers[0].id }]);

    fakeOAuthProvider.setProfileForCode('unverified-code', {
      email: `unverified-${Date.now()}@example.com`,
      emailVerified: false,
      providerUserId: `unverified-sub-${Date.now()}`,
    });
    const unverifiedStart = await request(baseUrl)
      .post('/v1/auth/oauth/google')
      .send({})
      .expect(200);
    const unverifiedState = new URL(
      unverifiedStart.body.data.authorizeUrl as string,
    ).searchParams.get('state');

    const unverifiedResponse = await request(baseUrl)
      .get('/v1/auth/oauth/google/callback')
      .query({ code: 'unverified-code', state: unverifiedState })
      .expect(401);

    expect(unverifiedResponse.body).toMatchObject({
      code: 401,
      data: null,
    });
  });

  it('prevents OAuth open redirects at start and rejects callback-time returnTo tampering', async () => {
    fakeOAuthProvider.setProfileForCode('safe-code', {
      email: `safe-${Date.now()}@example.com`,
      emailVerified: true,
      providerUserId: `safe-sub-${Date.now()}`,
    });
    const startResponse = await request(baseUrl)
      .post('/v1/auth/oauth/google')
      .send({ returnTo: 'https://evil.example.com/phish' })
      .expect(200);
    const state = new URL(startResponse.body.data.authorizeUrl as string).searchParams.get('state');

    const callbackResponse = await request(baseUrl)
      .get('/v1/auth/oauth/google/callback')
      .query({ code: 'safe-code', state })
      .expect(302);

    expect(callbackResponse.headers.location).toBe('http://localhost:3002');

    const tamperStart = await request(baseUrl).post('/v1/auth/oauth/google').send({}).expect(200);
    const tamperState = new URL(tamperStart.body.data.authorizeUrl as string).searchParams.get(
      'state',
    );

    await request(baseUrl)
      .get('/v1/auth/oauth/google/callback')
      .query({ code: 'safe-code', state: tamperState, returnTo: 'https://evil.example.com' })
      .expect(400);
  });

  it('lists owned sessions and returns owner-isolated trends with analyzer versions', async () => {
    const owner = await registerAndLogin('trend-owner');
    const otherWithSession = await registerAndLogin('trend-other-with-session');
    const emptyOther = await registerAndLogin('trend-empty-other');
    const olderSessionId = await seedAnalyzedSession({
      analyzerVersion: 'pyin-1',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      pitchStabilityCents: 2.5,
      userId: owner.userId,
    });
    const newerSessionId = await seedAnalyzedSession({
      analyzerVersion: 'pyin-2',
      createdAt: new Date('2026-01-02T00:00:00.000Z'),
      pitchStabilityCents: 1.25,
      songTitle: '여름밤',
      userId: owner.userId,
    });
    const otherSessionId = await seedAnalyzedSession({
      analyzerVersion: 'pyin-1',
      createdAt: new Date('2026-01-03T00:00:00.000Z'),
      pitchStabilityCents: 99,
      songTitle: '다른 사람의 곡',
      userId: otherWithSession.userId,
    });

    const sessionsResponse = await request(baseUrl)
      .get('/v1/sessions')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);

    expect(sessionsResponse.body).toMatchObject({
      code: 200,
      data: {
        items: expect.any(Array),
        nextCursor: null,
      },
      message: 'ok',
    });
    const listedSessionIds = (sessionsResponse.body.data.items as Array<{ id: string }>).map(
      (session) => session.id,
    );
    expect(listedSessionIds).toEqual([newerSessionId, olderSessionId]);
    expect(listedSessionIds).not.toContain(otherSessionId);
    expect(sessionsResponse.body.data.items[0].metric.analyzerVersion).toBe('pyin-2');
    expect(sessionsResponse.body.data.items[0]).toMatchObject({
      failureReason: null,
      memo: null,
      songTitle: '여름밤',
    });
    expect(sessionsResponse.body.data.items[1]).toMatchObject({
      failureReason: null,
      memo: null,
      songTitle: null,
    });

    const trendsResponse = await request(baseUrl)
      .get('/v1/trends?metric=pitch_stability_cents')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);

    expect(trendsResponse.body).toMatchObject({
      code: 200,
      data: {
        metric: 'pitch_stability_cents',
        points: [
          {
            analyzerVersion: 'pyin-1',
            sessionId: olderSessionId,
            songTitle: null,
            value: 2.5,
          },
          {
            analyzerVersion: 'pyin-2',
            sessionId: newerSessionId,
            songTitle: '여름밤',
            value: 1.25,
          },
        ],
        versions: ['pyin-1', 'pyin-2'],
      },
      message: 'ok',
    });
    expect(trendsResponse.body.data.points[0].recordedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(trendsResponse.body.data.points[1].recordedAt).toBe('2026-01-02T00:00:00.000Z');

    const otherTrendsResponse = await request(baseUrl)
      .get('/v1/trends?metric=pitch_stability_cents')
      .set('Authorization', `Bearer ${emptyOther.accessToken}`)
      .expect(200);

    expect(otherTrendsResponse.body).toMatchObject({
      code: 200,
      data: {
        metric: 'pitch_stability_cents',
        points: [],
        versions: [],
      },
      message: 'ok',
    });

    const invalidMetricResponse = await request(baseUrl)
      .get('/v1/trends?metric=nope')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(400);

    expect(invalidMetricResponse.body).toMatchObject({
      code: 400,
      data: null,
    });
  });

  it('pages through sessions created within the same millisecond without skipping any', async () => {
    const owner = await registerAndLogin('page-owner');
    const sessionIds: string[] = [];

    for (let index = 0; index < 5; index += 1) {
      const sessionId = await seedAnalyzedSession({
        analyzerVersion: 'pyin-1',
        createdAt: new Date('2026-01-01T00:00:00.123Z'),
        pitchStabilityCents: 1,
        userId: owner.userId,
      });
      // A JS Date cannot carry microseconds, so set them in SQL.
      await dataSource.query('UPDATE sessions SET created_at = $2::timestamptz WHERE id = $1', [
        sessionId,
        `2026-01-01T00:00:00.123${index}00Z`,
      ]);
      sessionIds.push(sessionId);
    }

    const seenIds: string[] = [];
    let cursor: string | null = null;

    for (let page = 0; page < 3; page += 1) {
      const response: { body: unknown } = await request(baseUrl)
        .get('/v1/sessions')
        .query(cursor === null ? { limit: 2 } : { cursor, limit: 2 })
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .expect(200);
      const { data } = response.body as {
        data: { items: Array<{ id: string }>; nextCursor: string | null };
      };

      seenIds.push(...data.items.map((item) => item.id));
      cursor = data.nextCursor;
    }

    expect(seenIds).toEqual([...sessionIds].reverse());
    expect(cursor).toBeNull();
  });

  it('reads grounded feedback, enqueues regeneration, restricts KB reindex, and enforces ownership', async () => {
    await redis.del(feedbackStream);
    const owner = await registerAndLogin('feedback-owner');
    const other = await registerAndLogin('feedback-other');
    const admin = await registerAndLoginEmail(ragAdminEmail);
    const sessionId = await seedAnalyzedSession({
      analyzerVersion: 'pyin-1',
      createdAt: new Date('2026-01-04T00:00:00.000Z'),
      userId: owner.userId,
    });
    const otherSessionId = await seedAnalyzedSession({
      analyzerVersion: 'pyin-1',
      createdAt: new Date('2026-01-05T00:00:00.000Z'),
      userId: other.userId,
    });

    const missingFeedback = await request(baseUrl)
      .get(`/v1/sessions/${sessionId}/feedback`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);

    expect(missingFeedback.body).toMatchObject({
      code: 200,
      data: null,
      message: 'ok',
    });

    const requestPath = `/v1/sessions/${sessionId}/feedback/request`;
    await request(baseUrl)
      .get(requestPath)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200, { code: 200, data: null, message: 'ok' });
    await request(baseUrl)
      .get(requestPath)
      .set('Authorization', `Bearer ${other.accessToken}`)
      .expect(404, { code: 404, data: null, message: 'Session not found' });

    await request(baseUrl)
      .get(`/v1/sessions/${sessionId}/feedback`)
      .set('Authorization', `Bearer ${other.accessToken}`)
      .expect(404);

    const enqueueResponse = await request(baseUrl)
      .post(`/v1/sessions/${sessionId}/feedback`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ force: true })
      .expect(202);

    expect(enqueueResponse.body).toMatchObject({
      code: 202,
      data: {
        entryId: expect.any(String),
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        status: 'queued',
      },
      message: 'ok',
    });
    await expect(redis.xlen(feedbackStream)).resolves.toBe(1);
    const feedbackEntries = await redis.xrange(feedbackStream, '-', '+');
    const feedbackPayload = parseStreamFields(feedbackEntries[0][1]);
    expect(feedbackPayload).toMatchObject({
      force: 'true',
      requestId: enqueueResponse.body.data.requestId,
      sessionId,
      type: 'feedback',
      userId: owner.userId,
    });
    const latestRequest = await request(baseUrl)
      .get(requestPath)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(latestRequest.body).toEqual({
      code: 200,
      data: {
        createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        failureReason: null,
        id: enqueueResponse.body.data.requestId,
        status: 'queued',
        updatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      },
      message: 'ok',
    });

    await request(baseUrl)
      .post(`/v1/sessions/${sessionId}/feedback`)
      .set('Authorization', `Bearer ${other.accessToken}`)
      .send({})
      .expect(404);

    const deniedReindex = await request(baseUrl)
      .post('/v1/kb/reindex')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({})
      .expect(403);

    expect(deniedReindex.body).toMatchObject({
      code: 403,
      data: null,
    });

    const reindexResponse = await request(baseUrl)
      .post('/v1/kb/reindex')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({})
      .expect(202);

    expect(reindexResponse.body).toMatchObject({
      code: 202,
      data: {
        entryId: expect.any(String),
        status: 'queued',
      },
      message: 'ok',
    });
    await expect(redis.xlen(feedbackStream)).resolves.toBe(2);
    const reindexEntries = await redis.xrange(feedbackStream, '-', '+');
    const reindexPayload = parseStreamFields(reindexEntries[1][1]);
    expect(reindexPayload).toMatchObject({
      type: 'reindex',
      userId: admin.userId,
    });

    const documentId = randomUUID();
    const chunkId = randomUUID();
    const feedbackId = randomUUID();
    await dataSource.query(
      `
        INSERT INTO kb_documents (id, source_path, title, type, content_hash)
        VALUES ($1, 'breath.md', 'Breath', 'technique', $2)
      `,
      [documentId, 'd'.repeat(64)],
    );
    await dataSource.query(
      `
        INSERT INTO kb_chunks (
          id, doc_id, chunk_index, content, content_hash, embedding, embedding_model
        )
        VALUES ($1, $2, 0, $3, $4, $5::vector, 'bge-m3')
      `,
      [
        chunkId,
        documentId,
        '호흡 압력을 낮게 유지하고 조용한 어택으로 시작하세요.',
        'c'.repeat(64),
        JSON.stringify(testEmbedding),
      ],
    );
    await dataSource.query(
      `
        INSERT INTO feedback (id, session_id, body, model, status, flags_hash)
        VALUES ($1, $2, $3, 'gemma4:26b-a4b-it-qat', 'grounded', $4)
      `,
      [feedbackId, sessionId, '호흡 압력을 먼저 안정화하세요.', 'f'.repeat(64)],
    );
    await dataSource.query(
      `
        INSERT INTO feedback_citations (feedback_id, chunk_id)
        VALUES ($1, $2)
      `,
      [feedbackId, chunkId],
    );

    const groundedFeedback = await request(baseUrl)
      .get(`/v1/sessions/${sessionId}/feedback`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);

    expect(groundedFeedback.body).toMatchObject({
      code: 200,
      data: {
        body: '호흡 압력을 먼저 안정화하세요.',
        citations: [
          {
            chunkId,
            docTitle: 'Breath',
            sourcePath: 'breath.md',
            snippet: expect.stringContaining('호흡 압력'),
          },
        ],
        flagsHash: 'f'.repeat(64),
        id: feedbackId,
        model: 'gemma4:26b-a4b-it-qat',
        sessionId,
        status: 'grounded',
      },
      message: 'ok',
    });

    await request(baseUrl)
      .get(`/v1/sessions/${otherSessionId}/feedback`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(404);

    await dataSource.query(
      "INSERT INTO weakness_flags (session_id, tag, severity) VALUES ($1, 'unstable_pitch', 'warning')",
      [sessionId],
    );
    // Keep the two feedback jobs, but do not run the unrelated reindex.
    await redis.xdel(feedbackStream, reindexEntries[1][0]);
    const second = await request(baseUrl)
      .post(`/v1/sessions/${sessionId}/feedback`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ force: true })
      .expect(202);
    let modelAvailable = false;
    const model = createServer((req, res) => {
      res.writeHead(modelAvailable ? 200 : 404, { 'content-type': 'application/json' });
      if (!modelAvailable) {
        res.end(JSON.stringify({ error: 'model "test" not found, internal details' }));
      } else if (req.url === '/api/embed') {
        res.end(JSON.stringify({ embeddings: [testEmbedding] }));
      } else {
        const content = JSON.stringify({
          body: '복구된 피드백입니다.',
          cited_chunk_ids: [chunkId],
        });
        res.end(JSON.stringify({ message: { content } }));
      }
    });
    const listen = (port: number) =>
      new Promise<void>((resolve, reject) => {
        model.once('error', reject);
        model.listen(port, '127.0.0.1', () => {
          model.off('error', reject);
          resolve();
        });
      });
    const close = () =>
      new Promise<void>((resolve, reject) => {
        model.close((error) => (error === undefined ? resolve() : reject(error)));
      });
    await listen(0);
    const address = model.address();
    const dlqStream = `${feedbackStream}:dlq`;
    const feedbackGroup = 'srt23-e2e-rag';
    const getRequest = () =>
      request(baseUrl)
        .get(requestPath)
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .expect(200);
    try {
      if (address === null || typeof address === 'string') {
        throw new Error('Expected a TCP test server');
      }
      const runTestWorker = () =>
        runWorkerOnce(
          {
            EMBEDDING_MODEL: 'bge-m3',
            EMBEDDING_PROVIDER: 'ollama',
            FEEDBACK_DLQ_STREAM: dlqStream,
            FEEDBACK_GROUP: feedbackGroup,
            GENERATION_PROVIDER: 'ollama',
            OLLAMA_TIMEOUT_S: '2',
            OLLAMA_URL: `http://127.0.0.1:${address.port}`,
            WORKER_RAG_FAKE_PROVIDERS: 'false',
            XAUTOCLAIM_MIN_IDLE_MS: '5000',
          },
          'rag',
        );
      expect((await runTestWorker()).code).toBe(1);
      expect((await getRequest()).body.data).toMatchObject({
        failureReason: null,
        id: second.body.data.requestId,
        status: 'queued',
      });
      expect((await runTestWorker()).code).toBe(1);
      expect((await getRequest()).body.data).toEqual({
        createdAt: expect.any(String),
        failureReason: 'model_not_found',
        id: second.body.data.requestId,
        status: 'failed',
        updatedAt: expect.any(String),
      });
      const deadLetters = await redis.xrange(dlqStream, '-', '+');
      expect(deadLetters.map(([, fields]) => parseStreamFields(fields).deliveryCount)).toEqual([
        '1',
        '1',
      ]);
      await request(baseUrl)
        .get(`/v1/sessions/${sessionId}/feedback`)
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .expect(200, groundedFeedback.body);

      await close();
      const third = await request(baseUrl)
        .post(`/v1/sessions/${sessionId}/feedback`)
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .send({ force: true })
        .expect(202);
      expect((await runTestWorker()).code).toBe(1);
      expect((await getRequest()).body.data).toMatchObject({
        failureReason: null,
        id: third.body.data.requestId,
        status: 'retrying',
      });
      modelAvailable = true;
      await listen(address.port);
      // Age the pending entry without waiting or incrementing its delivery count.
      await redis.xclaim(
        feedbackStream,
        feedbackGroup,
        'test-idle',
        0,
        third.body.data.entryId,
        'IDLE',
        5000,
        'JUSTID',
      );
      expect((await runTestWorker()).code).toBe(0);
      expect((await getRequest()).body.data).toMatchObject({
        failureReason: null,
        id: third.body.data.requestId,
        status: 'succeeded',
      });
      const recoveredFeedback = await request(baseUrl)
        .get(`/v1/sessions/${sessionId}/feedback`)
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .expect(200);
      expect(recoveredFeedback.body.data.body).toContain('복구된 피드백입니다.');
    } finally {
      if (model.listening) {
        await close();
      }
      await redis.del(dlqStream);
    }
  });

  it('records a failed enqueue without exposing the Redis error or an older request', async () => {
    const owner = await registerAndLogin('feedback-enqueue-error');
    const sessionId = await seedAnalyzedSession({
      analyzerVersion: 'pyin-1',
      createdAt: new Date(),
      userId: owner.userId,
    });
    const path = `/v1/sessions/${sessionId}/feedback`;
    const auth = `Bearer ${owner.accessToken}`;
    await redis.del(feedbackStream);
    const first = await request(baseUrl).post(path).set('Authorization', auth).send({}).expect(202);

    // A wrong-type test key makes the real XADD fail without stopping shared Redis.
    await redis.set(feedbackStream, 'test wrong type');
    try {
      await request(baseUrl).post(path).set('Authorization', auth).send({}).expect(500, {
        code: 500,
        data: null,
        message: 'Internal server error',
      });
    } finally {
      await redis.del(feedbackStream);
    }

    const latest = await request(baseUrl)
      .get(`${path}/request`)
      .set('Authorization', auth)
      .expect(200);
    expect(latest.body.data).toMatchObject({ status: 'failed', failureReason: 'enqueue_failed' });
    expect(latest.body.data.id).not.toBe(first.body.data.requestId);
  });

  it('reverts and reapplies the feedback request migration with its cascade and index', async () => {
    await dataSource.undoLastMigration();
    try {
      expect(
        await dataSource.query("SELECT to_regclass('feedback_requests') AS table_name"),
      ).toEqual([{ table_name: null }]);
    } finally {
      await dataSource.runMigrations();
    }
    const owner = await registerAndLogin('feedback-migration');
    const sessionId = await seedAnalyzedSession({
      analyzerVersion: 'pyin-1',
      createdAt: new Date(),
      userId: owner.userId,
    });
    const requestId = randomUUID();
    await dataSource.query(
      "INSERT INTO feedback_requests (id, session_id, status) VALUES ($1, $2, 'queued')",
      [requestId, sessionId],
    );
    expect(
      await dataSource.query(
        "SELECT indexdef FROM pg_indexes WHERE tablename = 'feedback_requests'",
      ),
    ).toEqual(
      expect.arrayContaining([
        { indexdef: expect.stringContaining('USING btree (session_id, created_at)') },
      ]),
    );
    await dataSource.query('DELETE FROM sessions WHERE id = $1', [sessionId]);
    expect(
      await dataSource.query('SELECT id FROM feedback_requests WHERE id = $1', [requestId]),
    ).toEqual([]);
  });

  it('rate limits signed upload URL creation through session Redis', async () => {
    const owner = await registerAndLogin('upload-rate-owner');
    const payload = { contentType: 'audio/wav', filename: 'limited.wav' };

    for (let index = 0; index < 10; index += 1) {
      await request(baseUrl)
        .post('/v1/sessions/upload-url')
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .send(payload)
        .expect(201);
    }

    const blocked = await request(baseUrl)
      .post('/v1/sessions/upload-url')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send(payload)
      .expect(429);

    expect(blocked.body).toMatchObject({
      code: 429,
      data: null,
    });
    await expect(sessionRedis.keys('test-sess:throttle:upload:*')).resolves.not.toHaveLength(0);
  });

  it('uploads through a signed URL, enqueues analysis, worker stores metrics, and enforces ownership', async () => {
    await redis.del(analysisStream);
    await ensureAnalysisGroup();
    const owner = await registerAndLogin('session-owner');
    const other = await registerAndLogin('session-other');

    const uploadUrlResponse = await request(baseUrl)
      .post('/v1/sessions/upload-url')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        contentType: 'audio/wav',
        filename: 'sine.wav',
        memo: '  두 번째 녹음  ',
        songTitle: '  <b>여름밤</b>  ',
      })
      .expect(201);

    expect(uploadUrlResponse.body).toMatchObject({
      code: 201,
      data: {
        objectKey: expect.stringContaining(`/sessions/${uploadUrlResponse.body.data.sessionId}/`),
        sessionId: expect.any(String),
        uploadUrl: expect.stringContaining(fakeGcsEndpoint),
      },
      message: 'ok',
    });

    const sessionId = uploadUrlResponse.body.data.sessionId as string;
    const uploadUrl = uploadUrlResponse.body.data.uploadUrl as string;
    const wavBuffer = createSineWavBuffer(3);
    const uploadBody = wavBuffer.buffer.slice(
      wavBuffer.byteOffset,
      wavBuffer.byteOffset + wavBuffer.byteLength,
    ) as ArrayBuffer;
    const uploadResult = await fetch(uploadUrl, {
      body: uploadBody,
      headers: { 'content-type': 'audio/wav' },
      method: 'PUT',
    });

    expect(uploadResult.status).toBe(200);

    const workerResultPromise = runWorkerOnce();
    const streamLengthBeforeConfirm = await redis.xlen(analysisStream);

    const confirmResponse = await request(baseUrl)
      .post('/v1/sessions')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ sessionId })
      .expect(200);

    expect(confirmResponse.body).toMatchObject({
      code: 200,
      data: {
        failureReason: null,
        id: sessionId,
        memo: '두 번째 녹음',
        songTitle: '<b>여름밤</b>',
        status: 'uploaded',
        weaknessFlags: [],
      },
      message: 'ok',
    });
    await waitForStreamLength(redis, analysisStream, streamLengthBeforeConfirm + 1);

    const workerResult = await workerResultPromise;
    expect(workerResult.output).toContain('Analyzed session');
    expect(workerResult.code).toBe(0);

    const pending = await redis.xpending(analysisStream, analysisGroup);
    expect(pending[0]).toBe(0);

    const getResponse = await request(baseUrl)
      .get(`/v1/sessions/${sessionId}`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);

    expect(getResponse.body).toMatchObject({
      code: 200,
      data: {
        failureReason: null,
        id: sessionId,
        memo: '두 번째 녹음',
        metric: {
          analyzerVersion: 'pyin-2',
          durationS: expect.any(Number),
          dynamicRangeSt: expect.any(Number),
          f0MaxHz: expect.any(Number),
          f0MinHz: expect.any(Number),
          longestSustainS: expect.any(Number),
          pitchStabilityCents: expect.any(Number),
          voicedFrameCount: expect.any(Number),
          voicedRatio: expect.any(Number),
        },
        songTitle: '<b>여름밤</b>',
        status: 'analyzed',
      },
      message: 'ok',
    });
    expect(getResponse.body.data.metric.durationS).toBeCloseTo(3, 1);
    expect(getResponse.body.data.metric.voicedRatio).toBeGreaterThanOrEqual(0.98);
    expect(Math.abs(getResponse.body.data.metric.f0MinHz - 440)).toBeLessThanOrEqual(5);
    expect(Math.abs(getResponse.body.data.metric.f0MaxHz - 440)).toBeLessThanOrEqual(5);
    expect(getResponse.body.data.metric.pitchStabilityCents).toBeLessThanOrEqual(5);
    expect(getResponse.body.data.metric.longestSustainS).toBeGreaterThanOrEqual(2.9);
    expect(getResponse.body.data.metric.longestSustainS).toBeLessThanOrEqual(3);
    expect(getResponse.body.data.metric.dynamicRangeSt).toBeLessThanOrEqual(1);
    expect(getResponse.body.data.metric.voicedFrameCount).toBeGreaterThan(0);
    // One held note is an exercise, so its range is not judged.
    expect(getResponse.body.data.weaknessFlags).toEqual([]);

    const otherUserResponse = await request(baseUrl)
      .get(`/v1/sessions/${sessionId}`)
      .set('Authorization', `Bearer ${other.accessToken}`)
      .expect(404);

    expect(otherUserResponse.body).toMatchObject({
      code: 404,
      data: null,
    });
  });

  it('replays the session details migration around a row from the old schema', async () => {
    const owner = await registerAndLogin('migration-owner');
    const migration = new AddSessionDetails1782379900000();
    const runner = dataSource.createQueryRunner();
    const sessionId = randomUUID();
    const columnsSql = `
      SELECT column_name, character_maximum_length, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'sessions'
        AND column_name IN ('song_title', 'memo', 'failure_reason')
      ORDER BY column_name
    `;
    const expectedColumns = [
      { character_maximum_length: 32, column_name: 'failure_reason', is_nullable: 'YES' },
      { character_maximum_length: 200, column_name: 'memo', is_nullable: 'YES' },
      { character_maximum_length: 100, column_name: 'song_title', is_nullable: 'YES' },
    ];

    await runner.connect();
    await runner.startTransaction();
    try {
      await migration.down(runner);
      await runner.query(
        `INSERT INTO sessions (id, user_id, object_key, status) VALUES ($1, $2, $3, 'pending')`,
        [sessionId, owner.userId, `migration/${sessionId}`],
      );
      await migration.up(runner);
      expect(await runner.query(columnsSql)).toEqual(expectedColumns);
      await migration.down(runner);
      expect(await runner.query(columnsSql)).toEqual([]);
      await migration.up(runner);
      expect(await runner.query(columnsSql)).toEqual(expectedColumns);
      expect(
        await runner.query(
          'SELECT status, song_title, memo, failure_reason FROM sessions WHERE id = $1',
          [sessionId],
        ),
      ).toEqual([{ failure_reason: null, memo: null, song_title: null, status: 'pending' }]);
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  });

  it('finishes an over-limit upload on its first delivery and clears the reason on a successful replay', async () => {
    await redis.del(analysisStream);
    await ensureAnalysisGroup();
    const owner = await registerAndLogin('failure-owner');
    const { body } = await request(baseUrl)
      .post('/v1/sessions/upload-url')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ contentType: 'audio/wav', filename: 'sine.wav', memo: '   ' })
      .expect(201);
    const { maxBytes, objectKey, sessionId, uploadUrl } = body.data as {
      maxBytes: number;
      objectKey: string;
      sessionId: string;
      uploadUrl: string;
    };
    const uploaded = await fetch(uploadUrl, {
      // Two notes, three semitones apart.
      body: new Uint8Array(
        createSineWavBuffer(2.4, 16_000, (second) => (second < 1.2 ? 220 : 220 * 2 ** (3 / 12))),
      ),
      headers: {
        'content-type': 'audio/wav',
        'x-goog-content-length-range': `1,${maxBytes}`,
        'x-goog-if-generation-match': '0',
      },
      method: 'PUT',
    });
    expect(uploaded.ok).toBe(true);
    await request(baseUrl)
      .post('/v1/sessions')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ sessionId })
      .expect(200);
    await waitForStreamLength(redis, analysisStream, 1);
    const first = await runWorkerOnce({ MAX_AUDIO_DURATION_S: '1' });
    expect(first).toMatchObject({ code: 0, output: expect.stringContaining('audio_too_long') });
    expect(await redis.xlen(analysisStream)).toBe(0);
    expect(await redis.xlen(analysisDlq)).toBe(0);
    const getSession = () =>
      request(baseUrl)
        .get(`/v1/sessions/${sessionId}`)
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .expect(200);
    expect((await getSession()).body).toMatchObject({
      code: 200,
      data: {
        failureReason: 'audio_too_long',
        id: sessionId,
        memo: null,
        songTitle: null,
        status: 'failed',
      },
      message: 'ok',
    });

    await redis.xadd(analysisStream, '*', 'sessionId', sessionId, 'objectKey', objectKey);
    const replay = await runWorkerOnce();
    expect(replay).toMatchObject({ code: 0, output: expect.stringContaining('Analyzed session') });
    const analyzed = (await getSession()).body.data;
    expect(analyzed).toMatchObject({ failureReason: null, status: 'analyzed' });
    expect(analyzed.weaknessFlags).toEqual([
      expect.objectContaining({
        evidence: {
          analyzer_version: 'pyin-2',
          comparator: '<',
          metric: 'dynamic_range_st',
          observed: expect.closeTo(3, 1),
          threshold: 4,
        },
        severity: 'warning',
        tag: 'narrow_range',
      }),
    ]);

    // The same recording goes on to feedback, through the real RAG worker with fake models.
    const runRagWorkerOnce = () =>
      runWorkerOnce(
        {
          FEEDBACK_STREAM: feedbackStream,
          KB_DIR: join(process.cwd(), 'kb'),
          WORKER_RAG_FAKE_PROVIDERS: 'true',
        },
        'rag',
      );
    await redis.del(feedbackStream);
    await redis.xadd(feedbackStream, '*', 'type', 'reindex');
    expect(await runRagWorkerOnce()).toMatchObject({
      code: 0,
      output: expect.stringContaining('Reindexed KB'),
    });
    await request(baseUrl)
      .post(`/v1/sessions/${sessionId}/feedback`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({})
      .expect(202);
    expect(await runRagWorkerOnce()).toMatchObject({
      code: 0,
      output: expect.stringContaining(`Generated feedback for session ${sessionId}`),
    });
    expect(await redis.xlen(feedbackStream)).toBe(0);
    const latestRequest = await request(baseUrl)
      .get(`/v1/sessions/${sessionId}/feedback/request`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(latestRequest.body.data).toMatchObject({ status: 'succeeded', failureReason: null });
    const feedback = await request(baseUrl)
      .get(`/v1/sessions/${sessionId}/feedback`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(feedback.body.data).toMatchObject({ sessionId, status: 'grounded' });
    expect(
      feedback.body.data.citations.map((citation: { sourcePath: string }) => citation.sourcePath),
    ).toContainEqual(expect.stringContaining('range-expansion.md'));
  });

  it.each([false, true])(
    'retries unavailable storage and records the final failure (already analyzed: %s)',
    async (alreadyAnalyzed) => {
      await redis.del(analysisStream, analysisDlq);
      await ensureAnalysisGroup();
      const owner = await registerAndLogin('retry-owner');
      let sessionId: string;
      if (alreadyAnalyzed) {
        sessionId = await seedAnalyzedSession({ createdAt: new Date(), userId: owner.userId });
      } else {
        const response = await request(baseUrl)
          .post('/v1/sessions/upload-url')
          .set('Authorization', `Bearer ${owner.accessToken}`)
          .send({ contentType: 'audio/wav', filename: 'not-uploaded.wav' })
          .expect(201);
        sessionId = response.body.data.sessionId as string;
      }

      const getSession = () =>
        request(baseUrl)
          .get(`/v1/sessions/${sessionId}`)
          .set('Authorization', `Bearer ${owner.accessToken}`)
          .expect(200);
      await redis.xadd(
        analysisStream,
        '*',
        'sessionId',
        sessionId,
        'objectKey',
        `missing/${sessionId}.wav`,
      );
      const first = await runWorkerOnce();
      expect(first).toMatchObject({
        code: 1,
        output: expect.stringContaining('Failed to analyze session'),
      });
      expect((await getSession()).body.data).toMatchObject({
        failureReason: null,
        status: alreadyAnalyzed ? 'analyzed' : 'processing',
      });
      expect((await redis.xpending(analysisStream, analysisGroup))[0]).toBe(1);
      expect(await redis.xlen(analysisDlq)).toBe(0);

      const exhausted = await runWorkerOnce({
        ANALYSIS_MAX_RETRIES: '1',
        XAUTOCLAIM_MIN_IDLE_MS: '0',
      });
      expect(exhausted).toMatchObject({
        code: 0,
        output: expect.stringContaining('after 2 deliveries'),
      });
      expect(await redis.xlen(analysisStream)).toBe(0);
      const deadLetters = await redis.xrange(analysisDlq, '-', '+');
      expect(deadLetters.map(([, fields]) => parseStreamFields(fields))).toEqual([
        expect.objectContaining({ failedReason: 'max_retries_exceeded', sessionId }),
      ]);
      expect((await getSession()).body.data).toMatchObject({
        failureReason: alreadyAnalyzed ? null : 'processing_failed',
        status: alreadyAnalyzed ? 'analyzed' : 'failed',
      });
    },
  );
});
