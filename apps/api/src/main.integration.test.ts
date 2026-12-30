import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { migrateDatabase } from '@reviewpilot/db';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { freePort, killStartedApps, startApp } from '../../../tests/helpers/app-process.ts';

const WEBHOOK_SECRET = 'webhook-secret-for-tests-only-123';

const startApi = (env: Record<string, string>) =>
  startApp(new URL('./main.ts', import.meta.url), {
    GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
    ...env,
  });

async function expectReady(port: number, status: number, checks: Record<string, string>) {
  await vi.waitFor(
    async () => {
      const response = await fetch(`http://127.0.0.1:${String(port)}/ready`);
      expect(await response.json()).toMatchObject({ checks });
      expect(response.status).toBe(status);
    },
    { timeout: 15_000, interval: 100 },
  );
}

describe('the API process', () => {
  let postgres: StartedPostgreSqlContainer;
  let redis: StartedRedisContainer;
  let redisUrl: string;

  beforeAll(async () => {
    // Keep these images the same as docker-compose.yml.
    [postgres, redis] = await Promise.all([
      new PostgreSqlContainer('postgres:18.7-alpine').withPassword('pg-secret').start(),
      new RedisContainer('redis:8.12.2-alpine').withPassword('redis-secret').start(),
    ]);
    redisUrl = redis.getConnectionUrl();
  });

  afterEach(killStartedApps);

  afterAll(async () => {
    await Promise.all([postgres.stop(), redis.stop()]);
  });

  it('refuses to start with an invalid environment, without revealing values', async () => {
    const api = startApi({ DATABASE_URL: 'mysql://user:pg-secret@host/db' });
    expect(await api.exited).toEqual([1, null]);
    expect(api.output()).toContain('DATABASE_URL: invalid');
    expect(api.output()).toContain('REDIS_URL: missing');
    expect(api.output()).not.toContain('secret');
  });

  it('starts while Postgres is down, and reports it', async () => {
    const port = await freePort();
    const api = startApi({
      DATABASE_URL: `postgresql://user:pg-secret@127.0.0.1:${String(await freePort())}/app`,
      REDIS_URL: redisUrl,
      API_PORT: String(port),
    });
    await expectReady(port, 503, { postgres: 'failed', redis: 'ok' });
    expect(api.output()).not.toContain('secret');
  });

  it('never logs a rejected Redis password', async () => {
    const port = await freePort();
    const api = startApi({
      DATABASE_URL: postgres.getConnectionUri(),
      REDIS_URL: redisUrl.replace('redis-secret', 'wrong-secret'),
      API_PORT: String(port),
    });
    await expectReady(port, 503, { postgres: 'ok', redis: 'failed' });
    expect(api.output()).toContain('WRONGPASS');
    expect(api.output()).not.toContain('secret');
  });

  it('stores an installation from signed webhooks, once, and deletes it again', async () => {
    const connectionString = postgres.getConnectionUri();
    await migrateDatabase(connectionString);
    const port = await freePort();
    const api = startApi({
      DATABASE_URL: connectionString,
      REDIS_URL: redisUrl,
      API_PORT: String(port),
    });
    await expectReady(port, 200, { postgres: 'ok', redis: 'ok' });

    async function send(action: string, deliveryId: string, secret = WEBHOOK_SECRET) {
      const fixture = `../../../tests/fixtures/github/installation.${action}.json`;
      const body = readFileSync(new URL(fixture, import.meta.url));
      const signature = createHmac('sha256', secret).update(body).digest('hex');
      const response = await fetch(`http://127.0.0.1:${String(port)}/webhooks/github`, {
        method: 'POST',
        body,
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'installation',
          'x-github-delivery': deliveryId,
          'x-hub-signature-256': `sha256=${signature}`,
        },
      });
      return response.status;
    }

    const pool = new Pool({ connectionString });
    const storedNames = async () =>
      (await pool.query<{ name: string }>('SELECT full_name AS name FROM repositories')).rows
        .map((row) => row.name)
        .sort();
    try {
      expect(await send('created', 'forged', 'wrong-secret')).toBe(401);
      expect(await storedNames()).toEqual([]);

      const together = await Promise.all([send('created', 'one'), send('created', 'one')]);
      expect(together.sort()).toEqual([200, 202]);
      expect(await storedNames()).toEqual(['octo-org/api', 'octo-org/web']);

      expect(await send('deleted', 'two')).toBe(202);
      expect(await storedNames()).toEqual([]);
    } finally {
      await pool.end();
    }
    expect(api.output()).not.toMatch(/secret|octo-org/);
  });

  // Last, because it stops Redis for good.
  it('serves, notices Redis stopping, and shuts down cleanly on SIGTERM', async () => {
    const port = await freePort();
    const api = startApi({
      DATABASE_URL: postgres.getConnectionUri(),
      REDIS_URL: redisUrl,
      API_PORT: String(port),
    });
    await expectReady(port, 200, { postgres: 'ok', redis: 'ok' });

    await redis.stop();
    await expectReady(port, 503, { postgres: 'ok', redis: 'failed' });
    expect((await fetch(`http://127.0.0.1:${String(port)}/health`)).status).toBe(200);

    api.sendSignal('SIGTERM');
    expect(await api.exited).toEqual([0, null]);
    expect(api.output()).not.toContain('secret');
  });
});
