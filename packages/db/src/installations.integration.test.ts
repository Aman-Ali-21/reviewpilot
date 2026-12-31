import type { InstallationEvent, RepositoryRef } from '@reviewpilot/core';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from './client.ts';
import { migrateDatabase } from './migrate.ts';

const web = { githubRepositoryId: 1, fullName: 'octo-org/web' };
const api = { githubRepositoryId: 2, fullName: 'octo-org/api' };
const docs = { githubRepositoryId: 3, fullName: 'octo-org/docs' };

function created(id: number, repositories: RepositoryRef[]) {
  return {
    type: 'installation.created',
    githubInstallationId: id,
    account: 'octo-org',
    repositories,
  } satisfies InstallationEvent;
}

function changed(
  id: number,
  change: Partial<{ added: RepositoryRef[]; removedIds: number[]; listIncomplete: boolean }>,
) {
  return {
    type: 'repositories.changed',
    githubInstallationId: id,
    added: [],
    removedIds: [],
    listIncomplete: false,
    ...change,
  } satisfies InstallationEvent;
}

describe('applyInstallationEvent', () => {
  let container: StartedPostgreSqlContainer;
  let database: Database;
  let pool: Pool;
  let nextDelivery = 1;

  const apply = (event: InstallationEvent, deliveryId = `delivery-${String(nextDelivery++)}`) =>
    database.applyInstallationEvent({ deliveryId, eventName: 'installation' }, event);

  async function column(query: string): Promise<unknown[]> {
    return (await pool.query<{ value: unknown }>(query)).rows.map((row) => row.value);
  }
  const repositoryNames = () => column('SELECT full_name AS value FROM repositories ORDER BY 1');
  const deliveryIds = () =>
    column('SELECT delivery_id AS value FROM webhook_deliveries ORDER BY 1');
  const needsSync = () => column('SELECT needs_sync AS value FROM installations');
  const suspended = () => column('SELECT suspended_at IS NOT NULL AS value FROM installations');

  const onlyInstallation = async () => {
    const [installation] = await database.listInstallationsToSync(10);
    if (!installation) throw new Error('Expected an installation to sync');
    return installation;
  };
  const synced = async (list: RepositoryRef[]) =>
    database.replaceRepositories(await onlyInstallation(), list);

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
  });

  it('stores an installation with its repositories', async () => {
    expect(await apply(created(10, [web, api]))).toBe('applied');
    expect(await repositoryNames()).toEqual(['octo-org/api', 'octo-org/web']);
    // An event about another repository may have come too early, so the list is checked once.
    expect(await needsSync()).toEqual([true]);
  });

  it('adds, renames and removes repositories', async () => {
    await apply(created(10, [web, api]));
    const renamed = { ...api, fullName: 'octo-org/backend' };
    expect(await apply(changed(10, { added: [docs, renamed], removedIds: [1] }))).toBe('applied');
    expect(await repositoryNames()).toEqual(['octo-org/backend', 'octo-org/docs']);
  });

  it("never removes another installation's repository", async () => {
    await apply(created(10, [web]));
    await apply(created(20, [api]));
    await apply(changed(10, { removedIds: [2] }));
    expect(await repositoryNames()).toEqual(['octo-org/api', 'octo-org/web']);
  });

  it('moves a repository to the installation that reported it last', async () => {
    await apply(created(10, [web]));
    await apply(created(20, [web]));
    await apply({ type: 'installation.deleted', githubInstallationId: 10 });
    expect(await repositoryNames()).toEqual(['octo-org/web']);
  });

  it('marks an incomplete list, deletes nothing, and keeps the mark', async () => {
    await apply(created(10, [web]));
    await synced([web]);
    expect(await needsSync()).toEqual([false]);
    await apply(changed(10, { listIncomplete: true }));
    expect(await repositoryNames()).toEqual(['octo-org/web']);
    expect(await needsSync()).toEqual([true]);
    await apply(changed(10, { added: [api] }));
    expect(await needsSync()).toEqual([true]);
  });

  it('suspends and unsuspends', async () => {
    await apply(created(10, [web]));
    await apply({ type: 'installation.suspended', githubInstallationId: 10 });
    expect(await suspended()).toEqual([true]);
    await apply({ type: 'installation.unsuspended', githubInstallationId: 10 });
    expect(await suspended()).toEqual([false]);
    expect(await repositoryNames()).toEqual(['octo-org/web']);
  });

  it('deletes everything about an uninstalled account', async () => {
    await apply(created(10, [web, api]));
    expect(await apply({ type: 'installation.deleted', githubInstallationId: 10 })).toBe('applied');
    expect(await repositoryNames()).toEqual([]);
    expect(await column('SELECT account AS value FROM installations')).toEqual([]);
  });

  it('applies a delivery once when it arrives many times at once', async () => {
    await apply(created(10, []));
    const results = await Promise.all(
      Array.from({ length: 10 }, () => apply(changed(10, { added: [web] }), 'same')),
    );
    expect(results.filter((result) => result === 'applied')).toHaveLength(1);
    expect(results.filter((result) => result === 'duplicate')).toHaveLength(9);
  });

  it('does not repeat an old delivery after things have changed', async () => {
    await apply(created(10, [web]), 'install');
    await apply({ type: 'installation.deleted', githubInstallationId: 10 });
    expect(await apply(created(10, [web]), 'install')).toBe('duplicate');
    expect(await repositoryNames()).toEqual([]);
  });

  it('undoes everything when it fails halfway, so a redelivery works', async () => {
    await pool.query(`
      CREATE FUNCTION fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE 'boom'; END $$;
      CREATE TRIGGER fail BEFORE INSERT ON repositories FOR EACH ROW EXECUTE FUNCTION fail();`);
    try {
      await expect(apply(created(10, [web]), 'retried')).rejects.toThrow();
    } finally {
      await pool.query('DROP FUNCTION fail CASCADE');
    }
    expect(await deliveryIds()).toEqual([]);
    expect(await needsSync()).toEqual([]);

    expect(await apply(created(10, [web]), 'retried')).toBe('applied');
    expect(await repositoryNames()).toEqual(['octo-org/web']);
  });

  it.each([
    changed(99, { added: [web] }),
    { type: 'installation.suspended', githubInstallationId: 99 },
    { type: 'installation.deleted', githubInstallationId: 99 },
  ] satisfies InstallationEvent[])(
    'ignores $type for an unknown installation, and lets it be redelivered',
    async (event) => {
      expect(await apply(event)).toBe('unknown_installation');
      expect(await repositoryNames()).toEqual([]);
      expect(await deliveryIds()).toEqual([]);
    },
  );

  it('stores more repositories than separate query values allow', async () => {
    const many = Array.from({ length: 25_000 }, (_, index) => ({
      githubRepositoryId: index + 1,
      fullName: `octo-org/repository-${String(index)}`,
    }));
    expect(await apply(created(10, many))).toBe('applied');
    expect(await column('SELECT count(*)::int AS value FROM repositories')).toEqual([25_000]);
  });

  it("makes the list equal to GitHub's, without touching other installations", async () => {
    await apply(created(20, [docs]));
    await synced([docs]);
    await apply(created(10, [web, api]));
    const renamed = { ...web, fullName: 'octo-org/site' };
    expect(await synced([renamed, { githubRepositoryId: 4, fullName: 'octo-org/new' }])).toBe(true);
    expect(await repositoryNames()).toEqual(['octo-org/docs', 'octo-org/new', 'octo-org/site']);
    expect(await database.listInstallationsToSync(10)).toEqual([]);
  });

  it('accepts an empty list', async () => {
    await apply(created(10, [web]));
    expect(await synced([])).toBe(true);
    expect(await repositoryNames()).toEqual([]);
  });

  it('does not use a list that was fetched before the latest event', async () => {
    await apply(created(10, [web]));
    const installation = await onlyInstallation();
    await apply(changed(10, { added: [api] }));
    expect(await database.replaceRepositories(installation, [web])).toBe(false);
    expect(await repositoryNames()).toEqual(['octo-org/api', 'octo-org/web']);
    expect(await needsSync()).toEqual([true]);
  });

  it('does not sync a suspended installation', async () => {
    await apply(created(10, [web]));
    await apply({ type: 'installation.suspended', githubInstallationId: 10 });
    expect(await database.listInstallationsToSync(10)).toEqual([]);
  });

  it('deletes only old delivery records', async () => {
    await apply(created(10, []), 'old');
    await pool.query("UPDATE webhook_deliveries SET received_at = now() - interval '31 days'");
    await apply(changed(10, {}), 'new');
    expect(await database.deleteOldDeliveries(30)).toBe(1);
    expect(await deliveryIds()).toEqual(['new']);
  });
});
