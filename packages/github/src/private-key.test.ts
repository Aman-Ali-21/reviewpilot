import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makePrivateKey } from '../../../tests/helpers/fake-github.ts';
import { readPrivateKey } from './private-key.ts';

describe('readPrivateKey', () => {
  let directory: string;
  const file = (content: string) => {
    const path = join(directory, 'key.pem');
    writeFileSync(path, content);
    return path;
  };

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'reviewpilot-'));
  });
  afterAll(() => {
    rmSync(directory, { recursive: true });
  });

  it("converts GitHub's format to PKCS#8", () => {
    expect(readPrivateKey(file(makePrivateKey()))).toMatch(/^-+BEGIN PRIV/);
  });

  it('explains a missing or wrong file without showing it', () => {
    expect(() => readPrivateKey(join(directory, 'secret-name'))).toThrow(
      /^GITHUB_PRIVATE_KEY_FILE: the file cannot be read$/,
    );
    const { publicKey } = generateKeyPairSync('ed25519');
    const wrong = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    for (const content of ['secret-content', '', wrong]) {
      expect(() => readPrivateKey(file(content))).toThrow(
        /^GITHUB_PRIVATE_KEY_FILE: the file is not an RSA private key$/,
      );
    }
  });
});
