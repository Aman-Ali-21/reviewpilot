import { createPrivateKey } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** Reads the key file GitHub generates. Errors never contain any of its content. */
export function readPrivateKey(path: string): string {
  let content: string;
  try {
    content = readFileSync(path, 'utf8');
  } catch {
    throw new Error('GITHUB_PRIVATE_KEY_FILE: the file cannot be read');
  }
  try {
    const key = createPrivateKey(content);
    if (key.asymmetricKeyType !== 'rsa') throw new Error();
    // GitHub's files are PKCS#1. Everything can read PKCS#8.
    return key.export({ type: 'pkcs8', format: 'pem' }).toString();
  } catch {
    throw new Error('GITHUB_PRIVATE_KEY_FILE: the file is not an RSA private key');
  }
}
