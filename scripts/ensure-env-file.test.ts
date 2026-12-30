import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadApiEnv, loadWorkerEnv } from '../packages/config/src/index.ts';
import { ensureEnvFile } from './ensure-env-file.ts';

// The real example, so this fails if .env.example stops being usable.
const example = fileURLToPath(new URL('../.env.example', import.meta.url));

describe('ensureEnvFile', () => {
  const directories: string[] = [];
  let directory: string;

  function freshClone(): string {
    const path = mkdtempSync(join(tmpdir(), 'reviewpilot-'));
    copyFileSync(example, join(path, '.env.example'));
    directories.push(path);
    return path;
  }

  const readEnv = (path: string) => parseEnv(readFileSync(join(path, '.env'), 'utf8'));

  beforeEach(() => {
    directory = freshClone();
  });

  afterEach(() => {
    for (const path of directories.splice(0)) rmSync(path, { recursive: true });
  });

  it('creates a .env that both apps accept', () => {
    expect(ensureEnvFile(directory)).toBe('created');
    expect(loadApiEnv(readEnv(directory)).NODE_ENV).toBe('development');
    expect(loadWorkerEnv(readEnv(directory)).NODE_ENV).toBe('development');
  });

  it('gives every .env its own random webhook secret', () => {
    const other = freshClone();
    ensureEnvFile(directory);
    ensureEnvFile(other);
    const secret = readEnv(directory)['GITHUB_WEBHOOK_SECRET'];
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(readEnv(other)['GITHUB_WEBHOOK_SECRET']).not.toBe(secret);
  });

  it('never changes an existing .env, even one without a secret', () => {
    writeFileSync(join(directory, '.env'), 'FROM=me\n');
    expect(ensureEnvFile(directory)).toBe('kept');
    expect(readFileSync(join(directory, '.env'), 'utf8')).toBe('FROM=me\n');
  });

  it('has no usable secret in the committed example', () => {
    expect(() => loadApiEnv(parseEnv(readFileSync(example, 'utf8')))).toThrow(
      'GITHUB_WEBHOOK_SECRET: invalid',
    );
  });
});
