import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureEnvFile } from './ensure-env-file.ts';

describe('ensureEnvFile', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'reviewpilot-'));
    writeFileSync(join(directory, '.env.example'), 'FROM=example\n');
  });

  afterEach(() => {
    rmSync(directory, { recursive: true });
  });

  it('creates .env from the example when it is missing', () => {
    expect(ensureEnvFile(directory)).toBe('created');
    expect(readFileSync(join(directory, '.env'), 'utf8')).toBe('FROM=example\n');
  });

  it('never overwrites an existing .env', () => {
    writeFileSync(join(directory, '.env'), 'FROM=me\n');
    expect(ensureEnvFile(directory)).toBe('kept');
    expect(readFileSync(join(directory, '.env'), 'utf8')).toBe('FROM=me\n');
  });
});
