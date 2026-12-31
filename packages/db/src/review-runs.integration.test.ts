import { RUN_STATES, type PullRequestEvent } from '@reviewpilot/core';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from './client.ts';
import { migrateDatabase } from './migrate.ts';
import type { ClaimedRun } from './review-runs.ts';

const FIRST = 'a'.repeat(40);
const SECOND = 'b'.repeat(40);

describe('review runs', () => {
  let container: StartedPostgreSqlContainer;
  let database: Database;
  let pool: Pool;
  let nextDelivery = 1;

  const newId = () => `delivery-${String(nextDelivery++)}`;
  const push = (headSha: string, change: Partial<PullRequestEvent> = {}, deliveryId = newId()) =>
    database.createReviewRun(
      { deliveryId, eventName: 'pull_request' },
      {
        type: 'pull_request.updated',
        githubInstallationId: 10,
        githubRepositoryId: 1,
        repositoryName: 'octo-org/web',
        prNumber: 7,
        headSha,
        ...change,
      },
      'v1',
    );
  const installationEvent = (type: 'installation.deleted' | 'installation.suspended') =>
    database.applyInstallationEvent(
      { deliveryId: newId(), eventName: 'installation' },
      { type, githubInstallationId: 10 },
    );

  async function pushed(headSha: string): Promise<number> {
    const result = await push(headSha);
    if (result.status !== 'created') throw new Error(`Expected a new run, got ${result.status}`);
    return result.runId;
  }
  async function claimed(id: number): Promise<ClaimedRun> {
    const run = await database.claimRun(id);
    if (!run) throw new Error('Expected to claim the run');
    return run;
  }
  async function runs(): Promise<string[]> {
    const { rows } = await pool.query<{ sha: string; status: string; reason: string | null }>(
      'SELECT left(head_sha, 1) AS sha, status, reason FROM review_runs ORDER BY id',
    );
    return rows.map(({ sha, status, reason }) => [sha, status, reason].filter(Boolean).join(' '));
  }

  beforeAll(async () => {
    // Keep this image the same as docker-compose.yml.
    container = await new PostgreSqlContainer('postgres:18.7-alpine').start();
    const connectionString = container.getConnectionUri();
    await migrateDatabase(connectionString);
    pool = new Pool({ connectionString });
    database = createDatabase({ connectionString, timeoutMs: 5_000, onIdleError: () => undefined });
  });

  afterAll(async () => {
    await database.close();
    await pool.end();
    await container.stop();
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE installations, webhook_deliveries CASCADE');
    await database.applyInstallationEvent(
      { deliveryId: newId(), eventName: 'installation' },
      {
        type: 'installation.created',
        githubInstallationId: 10,
        account: 'octo-org',
        repositories: [{ githubRepositoryId: 1, fullName: 'octo-org/web' }],
        listIncomplete: false,
      },
    );
  });

  it('creates one run when a delivery or a commit arrives many times at once', async () => {
    const same = await Promise.all([1, 2, 3].map(() => push(FIRST, {}, 'same')));
    const others = await Promise.all([1, 2, 3].map(() => push(FIRST)));
    expect(same.map((r) => r.status).sort()).toEqual(['created', 'duplicate', 'duplicate']);
    expect(others.map((r) => r.status)).toEqual(['exists', 'exists', 'exists']);
    expect(await runs()).toEqual(['a queued']);
  });

  it('cancels older runs of the same pull request only', async () => {
    const first = await claimed(await pushed(FIRST));
    await push(FIRST, { prNumber: 8 });
    await push(SECOND);
    expect(await runs()).toEqual(['a cancelled newer_commit', 'a queued', 'b queued']);
    expect(await database.ownsRun(first)).toBe(false);
    expect(await database.finishRun(first, 'completed')).toBe(false);
    expect(await database.releaseRun(first)).toBe(false);
  });

  it('keeps a completed run, and does not repeat it', async () => {
    const run = await claimed(await pushed(FIRST));
    expect(await database.finishRun(run, 'completed', { githubReviewId: 2 ** 40 })).toBe(true);
    expect((await push(FIRST)).status).toBe('exists');
    await push(SECOND);
    expect(await runs()).toEqual(['a completed', 'b queued']);
  });

  it.each(['failed', 'cancelled'] as const)('allows another run after one %s', async (status) => {
    await database.finishRun(await claimed(await pushed(FIRST)), status, { reason: 'test' });
    expect((await push(FIRST)).status).toBe('created');
    expect(await runs()).toEqual([`a ${status} test`, 'a queued']);
  });

  it.each([
    ['unknown installation', { githubInstallationId: 99 }],
    ['unknown repository', { githubRepositoryId: 99 }],
  ])('ignores an %s, and lets it be redelivered', async (_name, change) => {
    expect((await push(FIRST, change, 'again')).status).toBe('unknown_installation');
    expect(await runs()).toEqual([]);
    expect((await push(FIRST, {}, 'again')).status).toBe('created');
  });

  it('creates nothing while suspended', async () => {
    await installationEvent('installation.suspended');
    expect((await push(FIRST)).status).toBe('suspended');
    expect(await runs()).toEqual([]);
  });

  it('gives the worker what it needs, with the current repository name', async () => {
    const result = await push(FIRST, { repositoryName: 'octo-org/renamed' });
    expect(result.status === 'created' && (await database.claimRun(result.runId))).toMatchObject({
      attempt: 1,
      githubInstallationId: 10,
      githubRepositoryId: 1,
      repositoryName: 'octo-org/renamed',
      prNumber: 7,
      headSha: FIRST,
    });
  });

  it('lets only the latest of two workers finish a run', async () => {
    const id = await pushed(FIRST);
    const stopped = await claimed(id);
    const current = await claimed(id);
    expect(await database.finishRun(stopped, 'completed')).toBe(false);
    expect(await database.ownsRun(current)).toBe(true);
    expect(await database.finishRun(current, 'completed')).toBe(true);
    expect(await database.finishRun(current, 'failed')).toBe(false);
    expect(await database.claimRun(id)).toBeUndefined();
    expect(await runs()).toEqual(['a completed']);
  });

  it('gives up after five attempts', async () => {
    const id = await pushed(FIRST);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const run = await claimed(id);
      expect(run.attempt).toBe(attempt);
      await database.releaseRun(run);
    }
    expect(await database.claimRun(id)).toBeUndefined();
    expect(await runs()).toEqual(['a failed too_many_attempts']);
  });

  it('replaces a run whose commit is no longer the latest', async () => {
    const run = await claimed(await pushed(FIRST));
    expect((await database.replaceRun(run, SECOND)).runId).toBeTypeOf('number');
    expect(await runs()).toEqual(['a cancelled newer_commit', 'b queued']);
    expect(await database.replaceRun(run, SECOND)).toEqual({ runId: undefined });
    expect(await runs()).toHaveLength(2);
  });

  it('lists unfinished runs once they are old enough', async () => {
    const done = await claimed(await pushed(FIRST));
    await database.finishRun(done, 'skipped');
    const waiting = await pushed(SECOND);
    expect(await database.listUnfinishedRuns(60)).toEqual([]);
    expect(await database.listUnfinishedRuns(0)).toEqual([waiting]);
  });

  it('deletes runs with their installation', async () => {
    const run = await claimed(await pushed(FIRST));
    await installationEvent('installation.deleted');
    expect(await runs()).toEqual([]);
    expect(await database.finishRun(run, 'completed')).toBe(false);
  });

  it('stores every run state, and nothing else', async () => {
    const id = await pushed(FIRST);
    const set = (status: string) =>
      pool.query('UPDATE review_runs SET status = $1 WHERE id = $2', [status, id]);
    for (const state of RUN_STATES) await set(state);
    await expect(set('paused')).rejects.toThrow('review_runs_status_check');
  });
});
