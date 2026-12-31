import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { buildServer, type ServerOptions } from '../server.ts';

type Webhooks = ServerOptions['webhooks'];
type Apply = Webhooks['applyInstallationEvent'];
type CreateRun = Webhooks['createReviewRun'];

const secret = 'webhook-secret-for-tests-only-123';
const fixture = (name: string) =>
  readFileSync(new URL(`../../../../tests/fixtures/github/${name}.json`, import.meta.url));
const created = fixture('installation.created');
const sign = (body: Buffer) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

function setup(
  apply: Apply = () => Promise.resolve('applied'),
  createRun: CreateRun = () => Promise.resolve({ status: 'created', runId: 1 }),
) {
  const createReviewRun = vi.fn(createRun);
  const applyInstallationEvent = vi.fn(apply);
  const logs: string[] = [];
  const server = buildServer({
    checks: {},
    logLevel: 'trace',
    logStream: { write: (line) => void logs.push(line) },
    webhooks: { secret, applyInstallationEvent, createReviewRun },
  });
  const send = (body: Buffer, changes: Record<string, string | undefined> = {}) => {
    const headers: Record<string, string | undefined> = {
      'content-type': 'application/json',
      'x-github-event': 'installation',
      'x-github-delivery': 'delivery-1',
      'x-hub-signature-256': sign(body),
      ...changes,
    };
    // A header set to undefined is one that was not sent.
    const sent = Object.entries(headers).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, value] as const],
    );
    return server.inject({
      method: 'POST',
      url: '/webhooks/github',
      payload: body,
      headers: Object.fromEntries(sent),
    });
  };
  return { send, applyInstallationEvent, createReviewRun, logs: () => logs.join('') };
}

describe('POST /webhooks/github', () => {
  it('applies a signed event', async () => {
    const { send, applyInstallationEvent } = setup();
    expect((await send(created)).statusCode).toBe(202);
    expect(applyInstallationEvent).toHaveBeenCalledExactlyOnceWith(
      { deliveryId: 'delivery-1', eventName: 'installation' },
      expect.objectContaining({ type: 'installation.created', githubInstallationId: 5001 }),
    );
  });

  it.each([
    ['duplicate', 200],
    ['unknown_installation', 202],
  ] as const)('answers %s with %i', async (result, status) => {
    const { send } = setup(() => Promise.resolve(result));
    expect((await send(created)).statusCode).toBe(status);
  });

  it('stores a run for a pull request', async () => {
    const { send, createReviewRun, applyInstallationEvent } = setup();
    const opened = fixture('pull_request.opened');
    expect((await send(opened, { 'x-github-event': 'pull_request' })).statusCode).toBe(202);
    expect(createReviewRun).toHaveBeenCalledExactlyOnceWith(
      { deliveryId: 'delivery-1', eventName: 'pull_request' },
      expect.objectContaining({ prNumber: 7, githubRepositoryId: 9001 }),
    );
    expect(applyInstallationEvent).not.toHaveBeenCalled();
  });

  it.each([
    ['duplicate', 200],
    ['exists', 200],
    ['unknown_installation', 202],
    ['suspended', 202],
  ] as const)('answers a pull request that is %s with %i', async (status, code) => {
    const { send } = setup(undefined, () => Promise.resolve({ status }));
    const response = await send(fixture('pull_request.opened'), {
      'x-github-event': 'pull_request',
    });
    expect(response.statusCode).toBe(code);
  });

  it.each([
    ['a missing signature', undefined],
    ['a wrong signature', `sha256=${'0'.repeat(64)}`],
  ])('answers %s with 401 and does nothing', async (_name, signature) => {
    const { send, applyInstallationEvent } = setup();
    const response = await send(created, { 'x-hub-signature-256': signature });
    expect(response.statusCode).toBe(401);
    expect(applyInstallationEvent).not.toHaveBeenCalled();
  });

  it('checks the signature against the exact bytes, not re-encoded JSON', async () => {
    const { send } = setup();
    const spaced = Buffer.concat([Buffer.from('\n  '), created]);
    expect((await send(spaced)).statusCode).toBe(202);
    expect((await send(spaced, { 'x-hub-signature-256': sign(created) })).statusCode).toBe(401);
  });

  it('checks the signature before anything else', async () => {
    const { send } = setup();
    const bad = { 'x-hub-signature-256': 'sha256=bad' };
    expect((await send(Buffer.from('not json'), bad)).statusCode).toBe(401);
    expect((await send(created, { ...bad, 'x-github-event': 'ping' })).statusCode).toBe(401);
  });

  it('answers events it does not use with 204', async () => {
    const { send, applyInstallationEvent } = setup();
    expect((await send(created, { 'x-github-event': 'ping' })).statusCode).toBe(204);
    expect(applyInstallationEvent).not.toHaveBeenCalled();
  });

  it.each([
    ['a body that is not JSON', Buffer.from('not json'), {}],
    ['missing fields', Buffer.from('{"action":"deleted"}'), {}],
    ['no delivery ID', created, { 'x-github-delivery': undefined }],
    ['no event name', created, { 'x-github-event': undefined }],
  ])('answers %s with 400', async (_name, body, headers) => {
    const { send, applyInstallationEvent } = setup();
    expect((await send(body, headers)).statusCode).toBe(400);
    expect(applyInstallationEvent).not.toHaveBeenCalled();
  });

  it('accepts 5 MB and answers anything larger with 413', async () => {
    const { send } = setup();
    const limit = 5 * 1024 * 1024;
    const padded = Buffer.concat([created, Buffer.alloc(limit - created.length, ' ')]);
    expect((await send(padded)).statusCode).toBe(202);
    expect((await send(Buffer.concat([padded, Buffer.from(' ')]))).statusCode).toBe(413);
  });

  it('answers 503 when the database fails', async () => {
    const { send } = setup(() => Promise.reject(new Error('down')));
    expect((await send(created)).statusCode).toBe(503);
  });

  it('logs the delivery ID, but never the body, signature or secret', async () => {
    const cause = new Error('connection refused');
    const { send, logs } = setup(() =>
      Promise.reject(new Error('Failed query, params: octo-org/web', { cause })),
    );
    await send(created);
    await send(created, { 'x-hub-signature-256': `sha256=${'0'.repeat(64)}` });
    await send(Buffer.from('{"action":"deleted","installation":{"id":"octo-org"}}'));
    expect(logs()).toContain('delivery-1');
    expect(logs()).toContain('connection refused');
    expect(logs()).toContain('installation.id');
    expect(logs()).not.toMatch(/octo-org|sha256=|webhook-secret/);
  });
});
