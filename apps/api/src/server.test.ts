import { describe, expect, it, vi } from 'vitest';
import { buildServer } from './server.ts';

const up = () => Promise.resolve();
const down = () =>
  Promise.reject(new Error('connect failed for postgresql://user:hunter2@db.internal/app'));

function serverWith(checks: Record<string, () => Promise<void>>) {
  return buildServer({
    checks,
    logLevel: 'silent',
    webhooks: {
      secret: 'unused',
      applyInstallationEvent: () => Promise.resolve('applied'),
      createReviewRun: () => Promise.resolve({ status: 'exists' }),
    },
  });
}

describe('GET /health', () => {
  it('is 200 even when every dependency is down, and does not call them', async () => {
    const check = vi.fn(down);
    const response = await serverWith({ postgres: check, redis: check }).inject('/health');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
    expect(check).not.toHaveBeenCalled();
  });
});

describe('GET /ready', () => {
  it('is 200 when every dependency answers', async () => {
    const response = await serverWith({ postgres: up, redis: up }).inject('/ready');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok', checks: { postgres: 'ok', redis: 'ok' } });
  });

  it.each([
    ['postgres', { postgres: down, redis: up }, { postgres: 'failed', redis: 'ok' }],
    ['redis', { postgres: up, redis: down }, { postgres: 'ok', redis: 'failed' }],
    ['both', { postgres: down, redis: down }, { postgres: 'failed', redis: 'failed' }],
  ])('is 503 and names the failure when down: %s', async (_name, checks, expected) => {
    const response = await serverWith(checks).inject('/ready');
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: 'unavailable', checks: expected });
  });

  it('never reveals connection details', async () => {
    const response = await serverWith({ postgres: down }).inject('/ready');
    expect(response.body).not.toMatch(/hunter2|postgresql:|db\.internal/);
  });
});
