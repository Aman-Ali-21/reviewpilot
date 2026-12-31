import { migrateDatabase } from '@reviewpilot/db';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { freePort, killStartedApps, startApp } from '../../../tests/helpers/app-process.ts';
import { sendWebhook, WEBHOOK_SECRET } from '../../../tests/helpers/send-webhook.ts';

const app = (name: string) => new URL(`../../${name}/src/main.ts`, import.meta.url);

describe('from webhook to worker', () => {
  let postgres: StartedPostgreSqlContainer;
  let redis: StartedRedisContainer | undefined;
  let pool: Pool;

  beforeAll(async () => {
    // Keep these images the same as docker-compose.yml.
    postgres = await new PostgreSqlContainer('postgres:18.7-alpine').start();
    await migrateDatabase(postgres.getConnectionUri());
    pool = new Pool({ connectionString: postgres.getConnectionUri() });
  });

  afterAll(async () => {
    killStartedApps();
    await pool.end();
    await redis?.stop();
    await postgres.stop();
  });

  it('answers while Redis is down, and still does the run after the API died', async () => {
    const [apiPort, redisPort] = [await freePort(), await freePort()];
    const env = {
      DATABASE_URL: postgres.getConnectionUri(),
      REDIS_URL: `redis://127.0.0.1:${String(redisPort)}`,
      API_PORT: String(apiPort),
      GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
    };
    const api = startApp(app('api'), env);
    await vi.waitFor(() => fetch(`http://127.0.0.1:${String(apiPort)}/health`), 10_000);
    expect(await sendWebhook(apiPort, 'installation.created', 'one')).toBe(202);

    const started = Date.now();
    expect(await sendWebhook(apiPort, 'pull_request.opened', 'two')).toBe(202);
    expect(Date.now() - started).toBeLessThan(2_000);

    // The job was only in the API's memory, so it is lost now.
    killStartedApps();
    await api.exited;
    const statuses = async () =>
      (await pool.query<{ status: string }>('SELECT status FROM review_runs ORDER BY id')).rows.map(
        (row) => row.status,
      );
    expect(await statuses()).toEqual(['queued']);
    // The worker leaves new runs to the API for a while.
    await pool.query("UPDATE review_runs SET created_at = now() - interval '1 minute'");

    const worker = startApp(app('worker'), env);
    redis = await new RedisContainer('redis:8.12.2-alpine')
      .withExposedPorts({ container: 6379, host: redisPort })
      .start();
    await vi.waitFor(async () => {
      expect(await statuses()).toEqual(['skipped']);
    }, 20_000);

    worker.sendSignal('SIGTERM');
    expect(await worker.exited).toEqual([0, null]);
    expect(worker.output() + api.output()).not.toMatch(/octo-org|webhook-secret/);
  }, 90_000);
});
