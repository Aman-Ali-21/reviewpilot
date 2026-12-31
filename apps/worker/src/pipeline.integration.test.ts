import { migrateDatabase } from '@reviewpilot/db';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { freePort, killStartedApps, startApp } from '../../../tests/helpers/app-process.ts';
import { fakeAppSettings, startFakeGitHub } from '../../../tests/helpers/fake-github.ts';
import { sendWebhook, WEBHOOK_SECRET } from '../../../tests/helpers/send-webhook.ts';

const app = (name: string) => new URL(`../../${name}/src/main.ts`, import.meta.url);

// The tests build on each other: one pull request goes through its life.
describe('from webhook to comment', () => {
  let postgres: StartedPostgreSqlContainer;
  let redis: StartedRedisContainer | undefined;
  let pool: Pool;
  let github: Awaited<ReturnType<typeof startFakeGitHub>>;
  let settings: ReturnType<typeof fakeAppSettings>;
  let env: Record<string, string>;
  let apiPort: number;
  let redisPort: number;
  const started: ReturnType<typeof startApp>[] = [];

  function start(name: string) {
    const running = startApp(app(name), env);
    started.push(running);
    return running;
  }
  async function startApi() {
    const api = start('api');
    await vi.waitFor(() => fetch(`http://127.0.0.1:${String(apiPort)}/health`), 10_000);
    return api;
  }
  const statuses = async () =>
    (await pool.query<{ status: string }>('SELECT status FROM review_runs ORDER BY id')).rows.map(
      (row) => row.status,
    );
  const reviewedCommits = () => github.state.reviews.map((review) => review['commit_id']);
  // The worker leaves new runs to the API for a while. This makes them look older.
  const ageRuns = () =>
    pool.query("UPDATE review_runs SET created_at = created_at - interval '1 minute'");

  beforeAll(async () => {
    // Keep these images the same as docker-compose.yml.
    postgres = await new PostgreSqlContainer('postgres:18.7-alpine').start();
    await migrateDatabase(postgres.getConnectionUri());
    pool = new Pool({ connectionString: postgres.getConnectionUri() });
    github = await startFakeGitHub();
    github.state.files = [
      { filename: 'logo.png' },
      { filename: 'src/a.ts', patch: '@@ -10,2 +10,3 @@\n context\n+added\n context' },
    ];
    // The webhook also names octo-org/api, which GitHub no longer lists.
    github.state.repositories = [{ id: 9001, full_name: 'octo-org/web' }];
    settings = fakeAppSettings(github.url);
    apiPort = await freePort();
    redisPort = await freePort();
    env = {
      ...settings.env,
      DATABASE_URL: postgres.getConnectionUri(),
      REDIS_URL: `redis://127.0.0.1:${String(redisPort)}`,
      API_PORT: String(apiPort),
      GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
    };
  });

  afterAll(async () => {
    killStartedApps();
    settings.remove();
    await github.stop();
    await pool.end();
    await redis?.stop();
    await postgres.stop();
  });

  it('answers while Redis is down, and still comments after the API died', async () => {
    const api = await startApi();
    expect(await sendWebhook(apiPort, 'installation.created', 'one')).toBe(202);
    const before = Date.now();
    expect(await sendWebhook(apiPort, 'pull_request.opened', 'two')).toBe(202);
    expect(Date.now() - before).toBeLessThan(2_000);

    // The job was only in the API's memory, so it is lost now.
    killStartedApps();
    await api.exited;
    expect(await statuses()).toEqual(['queued']);
    await ageRuns();

    const worker = start('worker');
    redis = await new RedisContainer('redis:8.12.2-alpine')
      .withExposedPorts({ container: 6379, host: redisPort })
      .start();
    await vi.waitFor(async () => {
      expect(await statuses()).toEqual(['completed']);
    }, 20_000);
    expect(github.state.reviews).toMatchObject([
      {
        commit_id: 'a'.repeat(40),
        comments: [{ path: 'src/a.ts', line: 11, side: 'RIGHT' }],
      },
    ]);

    await vi.waitFor(async () => {
      const { rows } = await pool.query('SELECT full_name FROM repositories');
      expect(rows).toEqual([{ full_name: 'octo-org/web' }]);
    }, 5_000);

    worker.sendSignal('SIGTERM');
    expect(await worker.exited).toEqual([0, null]);
  }, 60_000);

  it('posts once when the worker dies right after GitHub accepts the review', async () => {
    await startApi();
    const worker = start('worker');
    github.state.pullRequest.head.sha = 'b'.repeat(40);
    github.state.intercept = (request) => {
      if (!request.startsWith('POST /repos')) return undefined;
      killStartedApps();
      return 'hang';
    };
    expect(await sendWebhook(apiPort, 'pull_request.synchronize', 'three')).toBe(202);
    await worker.exited;
    expect(await statuses()).toEqual(['completed', 'running']);
    expect(reviewedCommits()).toHaveLength(2);

    // Losing the queue as well is the worst case, and quicker than waiting for the job's lock.
    github.state.intercept = undefined;
    await redis?.exec(['redis-cli', 'FLUSHALL']);
    await ageRuns();
    await startApi();
    start('worker');
    await vi.waitFor(async () => {
      expect(await statuses()).toEqual(['completed', 'completed']);
    }, 20_000);
    expect(reviewedCommits()).toEqual(['a'.repeat(40), 'b'.repeat(40)]);
  }, 60_000);

  it('does nothing for a redelivery or a second event about the same commit', async () => {
    expect(await sendWebhook(apiPort, 'pull_request.synchronize', 'three')).toBe(200);
    expect(await sendWebhook(apiPort, 'pull_request.synchronize', 'four')).toBe(200);
    expect(await statuses()).toHaveLength(2);
  });

  it('reviews the current commit when a webhook about an older one arrives late', async () => {
    github.state.pullRequest.head.sha = 'c'.repeat(40);
    await pool.query("DELETE FROM review_runs WHERE head_sha LIKE 'b%'");
    expect(await sendWebhook(apiPort, 'pull_request.synchronize', 'five')).toBe(202);
    await vi.waitFor(async () => {
      expect(await statuses()).toEqual(['completed', 'cancelled', 'completed']);
    }, 10_000);
    expect(reviewedCommits().at(-1)).toBe('c'.repeat(40));
    expect(github.state.reviews).toHaveLength(3);
  });

  it('logs no names, content, tokens or keys', () => {
    const output = started.map((running) => running.output()).join('');
    expect(output).toContain('run processed');
    expect(output).not.toMatch(/octo-org|src\/a\.ts|webhook-secret|fake-installation|BEGIN/);
  });
});
