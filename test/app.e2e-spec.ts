import { spawn } from 'node:child_process';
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
}

const analysisStream = process.env.ANALYSIS_STREAM ?? 'analysis:jobs';
const analysisGroup = process.env.ANALYSIS_GROUP ?? 'audio-workers';
const fakeGcsEndpoint = process.env.STORAGE_PUBLIC_ENDPOINT ?? 'http://localhost:4443';
const fakeGcsBucket = process.env.GCS_BUCKET ?? 'singruler-test';

jest.setTimeout(30_000);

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
    }, 20_000);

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
      'TRUNCATE TABLE session_metrics, sessions, auth_events, token_families, users RESTART IDENTITY CASCADE',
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
    };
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

    const loginResponse = await agent.post('/v1/auth/login').send({ email, password }).expect(200);
    const firstRefreshCookie = getRefreshCookiePair(loginResponse);
    const accessToken = loginResponse.body.data.accessToken as string;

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
    const wavBuffer = createSineWavBuffer();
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
          durationS: expect.any(Number),
          voicedRatio: expect.any(Number),
        },
        status: 'analyzed',
      },
      message: 'ok',
    });
    expect(getResponse.body.data.metric.durationS).toBeCloseTo(1, 1);
    expect(getResponse.body.data.metric.voicedRatio).toBeGreaterThanOrEqual(0.98);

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
