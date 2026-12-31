import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { freePort, killStartedApps, startApp } from '../../../tests/helpers/app-process.ts';
import { fakeAppSettings } from '../../../tests/helpers/fake-github.ts';

const startWorker = (env: Record<string, string>) =>
  startApp(new URL('./main.ts', import.meta.url), env);

describe('the worker process', () => {
  let redis: StartedRedisContainer | undefined;
  const app = fakeAppSettings('http://127.0.0.1:1');

  afterEach(killStartedApps);

  afterAll(async () => {
    app.remove();
    await redis?.stop();
  });

  it('refuses to start with an invalid environment, without revealing values', async () => {
    const worker = startWorker({ REDIS_URL: 'http://:redis-secret@host' });
    expect(await worker.exited).toEqual([1, null]);
    expect(worker.output()).toContain('REDIS_URL: invalid');
    expect(worker.output()).toContain('DATABASE_URL: missing');
    expect(worker.output()).not.toContain('secret');
  });

  it('waits for Redis, becomes ready when it appears, and stops cleanly on SIGTERM', async () => {
    const port = await freePort();
    const worker = startWorker({
      ...app.env,
      DATABASE_URL: 'postgresql://user:pg-secret@127.0.0.1:1/app',
      REDIS_URL: `redis://:redis-secret@127.0.0.1:${String(port)}`,
    });
    await vi.waitFor(() => {
      expect(worker.output()).toContain('Redis is unavailable');
    }, 10_000);
    expect(worker.output()).not.toContain('worker ready');

    // Keep this image the same as docker-compose.yml.
    redis = await new RedisContainer('redis:8.12.2-alpine')
      .withPassword('redis-secret')
      .withExposedPorts({ container: 6379, host: port })
      .start();
    await vi.waitFor(() => {
      expect(worker.output()).toContain('worker ready');
    }, 15_000);

    worker.sendSignal('SIGTERM');
    expect(await worker.exited).toEqual([0, null]);
    expect(worker.output()).not.toContain('secret');
  }, 90_000);
});
