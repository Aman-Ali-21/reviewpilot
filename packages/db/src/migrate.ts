import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client } from 'pg';

// The same relative path works from src/ and from dist/.
const migrationsFolder = fileURLToPath(new URL('../migrations', import.meta.url));

// Any fixed number works, as long as nothing else in this database uses it as a lock.
const MIGRATION_LOCK_ID = 4_812_001;

/** Applies the migrations that have not run yet. Safe to call from several processes at once. */
export async function migrateDatabase(connectionString: string): Promise<void> {
  const client = new Client({ connectionString, connectionTimeoutMillis: 5_000 });
  await client.connect();
  try {
    // The lock belongs to this connection, so closing it always releases the lock.
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    await migrate(drizzle(client), { migrationsFolder });
  } finally {
    await client.end();
  }
}
