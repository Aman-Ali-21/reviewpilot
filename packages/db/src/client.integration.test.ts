import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDatabase, type Database } from './client.ts';

describe('createDatabase against a real Postgres', () => {
  let container: StartedPostgreSqlContainer;
  let database: Database;
  const onIdleError = vi.fn<(error: Error) => void>();

  beforeAll(async () => {
    // Keep this image the same as docker-compose.yml.
    container = await new PostgreSqlContainer('postgres:18.7-alpine').start();
    database = createDatabase({
      connectionString: container.getConnectionUri(),
      timeoutMs: 2_000,
      onIdleError,
    });
  });

  afterAll(async () => {
    await database.close();
    await container.stop();
  });

  // One test, because the second half depends on the connection opened in the first.
  it('answers a ping, then survives and reports Postgres stopping', async () => {
    await expect(database.ping()).resolves.toBeUndefined();

    // Stop Postgres but keep the container, so its port mapping fails like a real outage.
    await container.exec(['su', 'postgres', '-c', 'pg_ctl stop -m fast']).catch(() => undefined);

    // Without an error handler on the pool, losing an idle connection would crash the process.
    await vi.waitFor(() => {
      expect(onIdleError).toHaveBeenCalled();
    }, 5_000);

    const startedAt = performance.now();
    await expect(database.ping()).rejects.toThrow();
    expect(performance.now() - startedAt).toBeLessThan(4_000);
  });
});
