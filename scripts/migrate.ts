// Applies database migrations: `pnpm db:migrate`.
import { EnvError, loadWorkerEnv } from '../packages/config/src/index.ts';
import { migrateDatabase } from '../packages/db/src/index.ts';
import { describeError } from '../packages/runtime/src/index.ts';

try {
  await migrateDatabase(loadWorkerEnv(process.env).DATABASE_URL);
  console.log('Database is up to date');
} catch (error) {
  if (error instanceof EnvError) {
    console.error(error.message);
  } else {
    // Drizzle wraps the real Postgres error, which says what went wrong.
    const reason = error instanceof Error && error.cause ? error.cause : error;
    console.error('Migration failed:', describeError(reason));
  }
  process.exitCode = 1;
}
