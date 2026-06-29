import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import Redis from 'ioredis';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';

interface HeaderResponse {
  headers: Record<string, string | string[] | undefined>;
}

interface AuthSession {
  accessToken: string;
  userId: string;
}

const analysisStream = process.env.ANALYSIS_STREAM ?? `analysis:jobs:e2e:${process.pid}`;
const analysisGroup = process.env.ANALYSIS_GROUP ?? `audio-workers-e2e-${process.pid}`;
process.env.ANALYSIS_STREAM = analysisStream;
process.env.ANALYSIS_GROUP = analysisGroup;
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

function createSineWavBuffer(durationS = 1, sampleRate = 16_000): Buffer {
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

  for (let index = 0; index < sampleCount; index += 1) {
    const sample = Math.sin((2 * Math.PI * 440 * index) / sampleRate) * 0.5;
    buffer.writeInt16LE(Math.round(sample * 32767), 44 + index * 2);
  }

  return buffer;
}

function resolvePythonBin(): string {
  const venvPython = join(process.cwd(), '.venv-worker-audio', 'bin', 'python');
  return existsSync(venvPython) ? venvPython : 'python3';
}

function runWorkerOnce(): Promise<{ code: number | null; output: string }> {
  const worker = spawn(resolvePythonBin(), ['-m', 'worker_audio'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      ANALYSIS_GROUP: analysisGroup,
      ANALYSIS_STREAM: analysisStream,
      GCS_BUCKET: fakeGcsBucket,
      PG_DSN: 'postgresql://app:app@localhost:5432/app',
      PYTHONPATH: join(process.cwd(), 'worker-audio'),
      REDIS_URL: 'redis://localhost:6379/0',
      STORAGE_ENDPOINT: fakeGcsEndpoint,
      STORAGE_PUBLIC_ENDPOINT: fakeGcsEndpoint,
      WORKER_BLOCK_MS: '15000',
      WORKER_METRICS_PORT: '0',
      WORKER_ONCE: 'true',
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
      reject(new Error(`worker-audio timed out. Output:\n${output}`));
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
  let redis: Redis;

  beforeAll(async () => {
    await ensureFakeGcsBucket();
    redis = new Redis('redis://localhost:6379/0', {
      enableReadyCheck: false,
      lazyConnect: true,
      maxRetriesPerRequest: 1,
    });
    await redis.connect();
    await redis.del(analysisStream);

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    configureHttpApp(app);
    await app.init();
    dataSource = app.get(DataSource);
    await dataSource.runMigrations();
    await dataSource.query(
      'TRUNCATE TABLE weakness_flags, session_metrics, sessions, auth_events, token_families, users RESTART IDENTITY CASCADE',
    );
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  afterAll(async () => {
    await redis.quit();
    await app.close();
  });

  async function registerAndLogin(emailPrefix: string): Promise<AuthSession> {
    const agent = request.agent(baseUrl);
    const email = `${emailPrefix}-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`;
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
          id, user_id, object_key, original_filename, content_type, status, created_at, updated_at
        )
        VALUES ($1, $2, $3, 'seed.wav', 'audio/wav', 'analyzed', $4, $4)
      `,
      [
        sessionId,
        values.userId,
        `users/${values.userId}/sessions/${sessionId}/seed.wav`,
        values.createdAt,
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
      userId: owner.userId,
    });
    const otherSessionId = await seedAnalyzedSession({
      analyzerVersion: 'pyin-1',
      createdAt: new Date('2026-01-03T00:00:00.000Z'),
      pitchStabilityCents: 99,
      userId: otherWithSession.userId,
    });

    const sessionsResponse = await request(baseUrl)
      .get('/v1/sessions')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);

    expect(sessionsResponse.body).toMatchObject({
      code: 200,
      data: expect.any(Array),
      message: 'ok',
    });
    const listedSessionIds = (sessionsResponse.body.data as Array<{ id: string }>).map(
      (session) => session.id,
    );
    expect(listedSessionIds).toEqual([newerSessionId, olderSessionId]);
    expect(listedSessionIds).not.toContain(otherSessionId);
    expect(sessionsResponse.body.data[0].metric.analyzerVersion).toBe('pyin-2');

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
            value: 2.5,
          },
          {
            analyzerVersion: 'pyin-2',
            sessionId: newerSessionId,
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

  it('uploads through a signed URL, enqueues analysis, worker stores metrics, and enforces ownership', async () => {
    await redis.del(analysisStream);
    await ensureAnalysisGroup();
    const owner = await registerAndLogin('session-owner');
    const other = await registerAndLogin('session-other');

    const uploadUrlResponse = await request(baseUrl)
      .post('/v1/sessions/upload-url')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ contentType: 'audio/wav', filename: 'sine.wav' })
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
        id: sessionId,
        status: 'uploaded',
        weaknessFlags: [],
      },
      message: 'ok',
    });
    await expect(redis.xlen(analysisStream)).resolves.toBe(streamLengthBeforeConfirm + 1);

    const workerResult = await workerResultPromise;
    expect(workerResult.code).toBe(0);
    expect(workerResult.output).toContain('Analyzed session');

    const pending = await redis.xpending(analysisStream, analysisGroup);
    expect(pending[0]).toBe(0);

    const getResponse = await request(baseUrl)
      .get(`/v1/sessions/${sessionId}`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);

    expect(getResponse.body).toMatchObject({
      code: 200,
      data: {
        id: sessionId,
        metric: {
          analyzerVersion: 'pyin-1',
          durationS: expect.any(Number),
          dynamicRangeSt: expect.any(Number),
          f0MaxHz: expect.any(Number),
          f0MinHz: expect.any(Number),
          longestSustainS: expect.any(Number),
          pitchStabilityCents: expect.any(Number),
          voicedFrameCount: expect.any(Number),
          voicedRatio: expect.any(Number),
        },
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
    expect(Array.isArray(getResponse.body.data.weaknessFlags)).toBe(true);
    expect(getResponse.body.data.weaknessFlags).toHaveLength(1);
    expect(getResponse.body.data.weaknessFlags[0]).toMatchObject({
      evidence: {
        analyzer_version: 'pyin-1',
        comparator: '<',
        metric: 'dynamic_range_st',
        threshold: 4,
      },
      severity: 'warning',
      tag: 'narrow_range',
    });
    expect(getResponse.body.data.weaknessFlags[0].evidence.observed).toBeLessThan(4);

    const otherUserResponse = await request(baseUrl)
      .get(`/v1/sessions/${sessionId}`)
      .set('Authorization', `Bearer ${other.accessToken}`)
      .expect(404);

    expect(otherUserResponse.body).toMatchObject({
      code: 404,
      data: null,
    });
  });
});
