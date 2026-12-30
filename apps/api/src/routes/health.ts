import { describeError } from '@reviewpilot/runtime';
import type { FastifyInstance } from 'fastify';

/** Resolves when the dependency works. Must reject within a few seconds when it does not. */
export type ReadinessCheck = () => Promise<void>;

export function registerHealthRoutes(
  server: FastifyInstance,
  checks: Readonly<Record<string, ReadinessCheck>>,
): void {
  // Is the process alive? Ignores dependencies, so an outage elsewhere never causes a restart.
  server.get('/health', () => ({ status: 'ok' }));

  // Can it do useful work? Hosts use this to decide whether to send traffic.
  server.get('/ready', async (request, reply) => {
    const results = await Promise.all(
      Object.entries(checks).map(async ([name, check]) => {
        try {
          await check();
          return [name, 'ok'] as const;
        } catch (error) {
          // The reason goes to the logs only. This route is public.
          request.log.warn({ dependency: name, error: describeError(error) }, 'not ready');
          return [name, 'failed'] as const;
        }
      }),
    );
    const ready = results.every(([, result]) => result === 'ok');
    return reply
      .code(ready ? 200 : 503)
      .send({ status: ready ? 'ok' : 'unavailable', checks: Object.fromEntries(results) });
  });
}
