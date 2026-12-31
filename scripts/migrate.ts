// Applies database migrations: `pnpm db:migrate`.
import { EnvError, loadMigrationEnv } from '../packages/config/src/index.ts';
import { migrateDatabase } from '../packages/db/src/index.ts';
import { describeError } from '../packages/runtime/src/index.ts';

try {
  await migrateDatabase(loadMigrationEnv(process.env).DATABASE_URL);
  console.log('Database is up to date');
} catch (error) {
  if (error instanceof EnvError) {
    console.error(error.message);
  } else {
    console.error('Migration failed:', describeError(error));
  }
  process.exitCode = 1;
}
