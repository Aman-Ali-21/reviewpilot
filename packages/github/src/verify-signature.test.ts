import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifySignature } from './verify-signature.ts';

// The example GitHub publishes for testing an implementation:
// https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
const secret = "It's a Secret to Everybody";
const body = Buffer.from('Hello, World!');
const hex = '757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17';
const signature = `sha256=${hex}`;

describe('verifySignature', () => {
  it("accepts GitHub's published example", () => {
    expect(verifySignature({ body, signature, secret })).toBe(true);
  });

  it('checks the bytes of a body that is not plain ASCII', () => {
    const unicode = Buffer.from('{"account":"José 🚀"}', 'utf8');
    const signed = `sha256=${createHmac('sha256', secret).update(unicode).digest('hex')}`;
    expect(verifySignature({ body: unicode, signature: signed, secret })).toBe(true);
  });

  it.each([
    ['one changed byte', Buffer.from('Hello, World?')],
    ['added whitespace', Buffer.from('Hello, World! ')],
    ['an empty body', Buffer.alloc(0)],
  ])('rejects %s', (_name, changed) => {
    expect(verifySignature({ body: changed, signature, secret })).toBe(false);
  });

  it('rejects a signature made with another secret', () => {
    expect(verifySignature({ body, signature, secret: 'another secret' })).toBe(false);
  });

  it.each([
    ['a missing header', undefined],
    ['an empty header', ''],
    ['no prefix', hex],
    ['the older SHA-1 prefix', `sha1=${hex}`],
    ['too few characters', signature.slice(0, -1)],
    ['too many characters', `${signature}0`],
    ['a trailing newline', `${signature}\n`],
    ['text that is not hex', `sha256=${'z'.repeat(64)}`],
    ['multi-byte text of the right length', `sha256=${'é'.repeat(64)}`],
    ['two signatures', `${signature}, ${signature}`],
    ['one wrong digit', `sha256=0${hex.slice(1)}`],
  ])('rejects %s without throwing', (_name, bad) => {
    expect(verifySignature({ body, signature: bad, secret })).toBe(false);
  });
});
