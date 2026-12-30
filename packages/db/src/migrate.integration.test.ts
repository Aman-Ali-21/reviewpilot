import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { eq, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrateDatabase } from './migrate.ts';
import { installations, repositories, webhookDeliveries } from './schema.ts';

const UNIQUE_VIOLATION = { cause: { code: '23505' } };
const FOREIGN_KEY_VIOLATION = { cause: { code: '23503' } };

describe('migrations', () => {
  let container: StartedPostgreSqlContainer;
  let pool: Pool;
  let db: NodePgDatabase;

  async function appliedMigrations(): Promise<unknown[]> {
    return (await db.execute(sql`SELECT * FROM drizzle.__drizzle_migrations ORDER BY id`)).rows;
  }

  async function addInstallation(githubInstallationId: number): Promise<number> {
    const [row] = await db
      .insert(installations)
      .values({ githubInstallationId, account: 'octo-org' })
      .returning({ id: installations.id });
    if (!row) throw new Error('Expected the inserted row');
    return row.id;
  }

  beforeAll(async () => {
    // Keep this image the same as docker-compose.yml.
    container = await new PostgreSqlContainer('postgres:18.7-alpine').start();
    pool = new Pool({ connectionString: container.getConnectionUri() });
    db = drizzle(pool);
    // Two at once on an empty database, like two copies of an app being deployed together.
    await Promise.all([
      migrateDatabase(container.getConnectionUri()),
      migrateDatabase(container.getConnectionUri()),
    ]);
  });

  afterAll(async () => {
    await pool.end();
    await container.stop();
  });

  beforeEach(async () => {
    await db.execute(sql`TRUNCATE installations, repositories, webhook_deliveries`);
  });

  it('changes nothing when run again, and keeps existing data', async () => {
    const before = await appliedMigrations();
    expect(before.length).toBeGreaterThan(0);
    await addInstallation(1);

    await migrateDatabase(container.getConnectionUri());

    expect(await appliedMigrations()).toEqual(before);
    expect(await db.$count(installations)).toBe(1);
  });

  it('deletes the repositories of a deleted installation, and no others', async () => {
    const removed = await addInstallation(1);
    const kept = await addInstallation(2);
    await db.insert(repositories).values([
      { installationId: removed, githubRepositoryId: 10, fullName: 'octo-org/a' },
      { installationId: removed, githubRepositoryId: 11, fullName: 'octo-org/b' },
      { installationId: kept, githubRepositoryId: 12, fullName: 'octo-org/c' },
    ]);

    await db.delete(installations).where(eq(installations.id, removed));

    const left = await db.select({ name: repositories.fullName }).from(repositories);
    expect(left).toEqual([{ name: 'octo-org/c' }]);
  });

  it('rejects duplicate GitHub IDs and delivery IDs', async () => {
    const installationId = await addInstallation(1);
    await expect(addInstallation(1)).rejects.toMatchObject(UNIQUE_VIOLATION);

    const repository = { installationId, githubRepositoryId: 10, fullName: 'octo-org/a' };
    await db.insert(repositories).values(repository);
    await expect(db.insert(repositories).values(repository)).rejects.toMatchObject(
      UNIQUE_VIOLATION,
    );

    const delivery = { deliveryId: 'delivery-1', event: 'installation' };
    await db.insert(webhookDeliveries).values(delivery);
    await expect(db.insert(webhookDeliveries).values(delivery)).rejects.toMatchObject(
      UNIQUE_VIOLATION,
    );
  });

  it('rejects a repository without an installation', async () => {
    await expect(
      db
        .insert(repositories)
        .values({ installationId: 999, githubRepositoryId: 10, fullName: 'octo-org/a' }),
    ).rejects.toMatchObject(FOREIGN_KEY_VIOLATION);
  });

  it('stores GitHub IDs larger than 32 bits, and safe defaults', async () => {
    const id = 5_000_000_000;
    await addInstallation(id);
    expect(await db.select().from(installations)).toEqual([
      expect.objectContaining({ githubInstallationId: id, suspendedAt: null, needsSync: false }),
    ]);
  });
});
