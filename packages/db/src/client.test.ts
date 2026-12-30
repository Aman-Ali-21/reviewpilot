import { createServer, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createDatabase } from './client.ts';

// These cases need no real Postgres, so they run with the unit tests.
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Accepts connections but never answers, like a frozen database. */
async function startSilentServer(): Promise<number> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Expected a TCP port');
  return address.port;
}

describe('createDatabase', () => {
  it('gives up on a server that never answers', async () => {
    const port = await startSilentServer();
    const database = createDatabase({
      connectionString: `postgresql://user:pass@127.0.0.1:${String(port)}/app`,
      timeoutMs: 200,
      onIdleError: () => undefined,
    });
    cleanups.push(() => database.close());

    const startedAt = performance.now();
    await expect(database.ping()).rejects.toThrow(/timeout/i);
    expect(performance.now() - startedAt).toBeLessThan(2_000);
  });

  it('can be closed twice', async () => {
    const database = createDatabase({
      connectionString: 'postgresql://user:pass@127.0.0.1:1/app',
      timeoutMs: 200,
      onIdleError: () => undefined,
    });
    await database.close();
    await expect(database.close()).resolves.toBeUndefined();
  });
});
