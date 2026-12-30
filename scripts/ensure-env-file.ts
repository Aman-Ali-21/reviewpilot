import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Creates .env from .env.example on a fresh clone, with its own random webhook secret.
 * Never touches an existing .env.
 */
export function ensureEnvFile(directory: string): 'created' | 'kept' {
  const content = readFileSync(join(directory, '.env.example'), 'utf8').replace(
    /^GITHUB_WEBHOOK_SECRET=$/m,
    () => `GITHUB_WEBHOOK_SECRET=${randomBytes(32).toString('hex')}`,
  );
  try {
    // "wx" fails if .env exists, so there is no gap between checking and writing.
    writeFileSync(join(directory, '.env'), content, { flag: 'wx', mode: 0o600 });
    return 'created';
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return 'kept';
    throw error;
  }
}
