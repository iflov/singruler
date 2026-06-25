import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';

interface HeaderResponse {
  headers: Record<string, string | string[] | undefined>;
}

function getRefreshCookiePair(response: HeaderResponse): string {
  const setCookie = response.headers['set-cookie'];
  const cookies = Array.isArray(setCookie) ? setCookie : setCookie === undefined ? [] : [setCookie];
  const refreshCookie = cookies.find((cookie) => cookie.startsWith('rt='));

  if (refreshCookie === undefined) {
    throw new Error('Refresh cookie was not set');
  }

  return refreshCookie.split(';')[0] ?? refreshCookie;
}

describe('AppController (e2e)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let dataSource: DataSource;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    configureHttpApp(app);
    await app.init();
    dataSource = app.get(DataSource);
    await dataSource.runMigrations();
    await dataSource.query(
      'TRUNCATE TABLE auth_events, token_families, users RESTART IDENTITY CASCADE',
    );
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
  });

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
});
