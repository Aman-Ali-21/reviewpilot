import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const WEBHOOK_SECRET = 'webhook-secret-for-tests-only-123';

/** Sends a signed fixture to a running API, and resolves to the response status. */
export async function sendWebhook(
  port: number,
  fixture: string,
  deliveryId: string,
  secret = WEBHOOK_SECRET,
): Promise<number> {
  const body = readFileSync(new URL(`../fixtures/github/${fixture}.json`, import.meta.url));
  const signature = createHmac('sha256', secret).update(body).digest('hex');
  const response = await fetch(`http://127.0.0.1:${String(port)}/webhooks/github`, {
    method: 'POST',
    body,
    headers: {
      'content-type': 'application/json',
      'x-github-event': fixture.replace(/\..*/, ''),
      'x-github-delivery': deliveryId,
      'x-hub-signature-256': `sha256=${signature}`,
    },
  });
  await response.arrayBuffer();
  return response.status;
}
