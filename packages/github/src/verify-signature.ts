import { createHmac, timingSafeEqual } from 'node:crypto';

const SIGNATURE_PATTERN = /^sha256=([0-9a-f]{64})$/;

export interface SignedWebhook {
  /** The exact bytes received. Parsing and re-encoding the JSON would change them. */
  body: Buffer;
  /** The X-Hub-Signature-256 header. */
  signature: string | undefined;
  secret: string;
}

/** Whether the webhook was signed with our secret, and so came from GitHub unchanged. */
export function verifySignature({ body, signature, secret }: SignedWebhook): boolean {
  const receivedHex = SIGNATURE_PATTERN.exec(signature ?? '')?.[1];
  if (receivedHex === undefined) return false;

  const expected = createHmac('sha256', secret).update(body).digest();
  // === stops at the first difference, and that timing could reveal a valid signature
  // piece by piece. The pattern guarantees equal lengths, which timingSafeEqual requires.
  return timingSafeEqual(Buffer.from(receivedHex, 'hex'), expected);
}
