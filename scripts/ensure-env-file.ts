import { constants, copyFileSync } from 'node:fs';
import { join } from 'node:path';

/** Creates .env from .env.example on a fresh clone. Never touches an existing .env. */
export function ensureEnvFile(directory: string): 'created' | 'kept' {
  try {
    // COPYFILE_EXCL makes the copy fail if .env exists, so there is no gap between check and write.
    copyFileSync(join(directory, '.env.example'), join(directory, '.env'), constants.COPYFILE_EXCL);
    return 'created';
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return 'kept';
    throw error;
  }
}
