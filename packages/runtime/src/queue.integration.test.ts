import { setTimeout as sleep } from 'node:timers/promises';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  consumeRuns,
  createRunQueue,
  type ConsumerOptions,
  type RunConsumer,
  type RunQueue,
} from './queue.ts';

const DOWN = 'redis://127.0.0.1:1';

describe('the run queue', () => {
  let container: StartedRedisContainer;
  let redis: Redis;
  let redisUrl: string;
  const open: (RunQueue | RunConsumer)[] = [];
  const onError = vi.fn<(error: Error) => void>();

  function track<T extends RunQueue | RunConsumer>(item: T): T {
    open.push(item);
    return item;
  }
  const queue = (url = redisUrl) => track(createRunQueue({ redisUrl: url, onError }));
  const consume = (process: ConsumerOptions['process'], change: Partial<ConsumerOptions> = {}) =>
    track(consumeRuns({ redisUrl, onError, concurrency: 1, process, ...change }));
  const jobKeys = () => redis.keys('bull:review-runs:run-*');

  beforeAll(async () => {
    // Keep this image the same as docker-compose.yml.
    container = await new RedisContainer('redis:8.12.2-alpine').start();
    redisUrl = container.getConnectionUrl();
    redis = new Redis(redisUrl);
  });

  afterEach(async () => {
    await Promise.all(open.splice(0).map((item) => item.close()));
    await redis.flushall();
    onError.mockReset();
  });

  afterAll(async () => {
    redis.disconnect();
    await container.stop();
  });

  it('gives a job to one worker, however often it was added, and leaves nothing behind', async () => {
    const runs = queue();
    await Promise.all([1, 1, 1, 2].map((id) => runs.add(id)));
    const seen: number[] = [];
    const process = (id: number) => {
      seen.push(id);
      return Promise.resolve(undefined);
    };
    consume(process);
    consume(process);
    await vi.waitFor(async () => {
      expect(seen.sort()).toEqual([1, 2]);
      expect(await jobKeys()).toEqual([]);
    }, 5_000);
    // A finished job does not block its ID.
    await runs.add(1);
    await vi.waitFor(() => {
      expect(seen).toHaveLength(3);
    }, 5_000);
  });

  it('runs a job again after the time it asks for', async () => {
    const times: number[] = [];
    consume(() => {
      times.push(Date.now());
      return Promise.resolve(times.length === 1 ? 500 : undefined);
    });
    const runs = queue();
    await runs.add(1);
    await sleep(200);
    await runs.add(1); // Must not start it early.
    await vi.waitFor(() => {
      expect(times).toHaveLength(2);
    }, 5_000);
    expect((times[1] ?? 0) - (times[0] ?? 0)).toBeGreaterThanOrEqual(480);
    expect(onError).not.toHaveBeenCalled();
  });

  it('reports a job that throws, and forgets it, so it can be added again', async () => {
    consume(() => Promise.reject(new Error('database is down')));
    await queue().add(1);
    await vi.waitFor(async () => {
      expect(onError).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ message: 'database is down' }),
      );
      expect(await jobKeys()).toEqual([]);
    }, 5_000);
  });

  it('hands the job of a worker that stopped to another one', async () => {
    const lockMs = 1_000;
    let release: () => void = () => undefined;
    const other = vi.fn(() => Promise.resolve(undefined));
    const stuck = vi.fn(
      () =>
        new Promise<undefined>((resolve) => {
          release = () => {
            resolve(undefined);
          };
        }),
    );
    consume(stuck, { lockMs, concurrency: 1, onError: () => undefined });
    await queue().add(1);
    await vi.waitFor(() => {
      expect(stuck).toHaveBeenCalled();
    }, 5_000);
    // What happens in Redis when a worker stops renewing its reservation.
    await redis.del('bull:review-runs:run-1:lock');

    consume(other, { lockMs });
    try {
      await vi.waitFor(() => {
        expect(stuck.mock.calls.length + other.mock.calls.length).toBe(2);
      }, 10_000);
    } finally {
      release();
    }
  });

  it('lets the current job finish when closing, and starts no other', async () => {
    const finished: number[] = [];
    let started = false;
    const consumer = consume(async (id) => {
      started = true;
      await sleep(500);
      finished.push(id);
      return undefined;
    });
    const runs = queue();
    await runs.add(1);
    await runs.add(2);
    await vi.waitFor(() => {
      expect(started).toBe(true);
    }, 5_000);
    await consumer.close();
    expect(finished).toEqual([1]);
    expect(await jobKeys()).toEqual(['bull:review-runs:run-2']);
  });

  it('closes while Redis is down, and rejects what was not added', async () => {
    const down = queue(DOWN);
    const adding = expect(down.add(1)).rejects.toThrow();
    const consumer = consume(() => Promise.resolve(undefined), { redisUrl: DOWN });
    await sleep(200);
    await Promise.all([down.close(), consumer.close()]);
    await adding;
    expect(onError).not.toHaveBeenCalled();
  }, 5_000);
});
