import { PROMPT_VERSION } from '@reviewpilot/core';
import { EnvError, loadApiEnv, type ApiEnv } from '@reviewpilot/config';
import { createDatabase } from '@reviewpilot/db';
import { connectRedis, createRunQueue, describeError, handleShutdown } from '@reviewpilot/runtime';
import { buildServer } from './server.ts';

const DEPENDENCY_TIMEOUT_MS = 2_000;

async function start(env: ApiEnv): Promise<void> {
  const database = createDatabase({
    connectionString: env.DATABASE_URL,
    timeoutMs: DEPENDENCY_TIMEOUT_MS,
    onIdleError: (error) => {
      server.log.warn({ error: describeError(error) }, 'lost an idle Postgres connection');
    },
  });
  const redis = connectRedis({
    url: env.REDIS_URL,
    timeoutMs: DEPENDENCY_TIMEOUT_MS,
    onConnected: () => {
      server.log.info('connected to Redis');
    },
    onConnectionLost: (error) => {
      server.log.warn({ error: describeError(error) }, 'Redis is unavailable, reconnecting');
    },
  });
  const queue = createRunQueue({
    redisUrl: env.REDIS_URL,
    onError: (error) => {
      server.log.error({ error: describeError(error) }, 'queue error');
    },
  });
  // Nobody waits for this: the run is stored, and the worker adds any job that is missing.
  const addToQueue = (runId: number) => {
    queue.add(runId).catch((error: unknown) => {
      server.log.warn({ runId, error: describeError(error) }, 'run not queued yet');
    });
  };
  const server = buildServer({
    logLevel: env.LOG_LEVEL,
    checks: { postgres: () => database.ping(), redis: () => redis.ping() },
    webhooks: {
      secret: env.GITHUB_WEBHOOK_SECRET,
      applyInstallationEvent: (delivery, event) => database.applyInstallationEvent(delivery, event),
      createReviewRun: async (delivery, event) => {
        const result = await database.createReviewRun(delivery, event, PROMPT_VERSION);
        if (result.status === 'created') addToQueue(result.runId);
        return result;
      },
    },
  });
  // Runs after the last request has finished, so requests never lose their connections.
  server.addHook('onClose', async () => {
    redis.close();
    await queue.close();
    await database.close();
  });

  handleShutdown({ log: server.log, close: () => server.close() });

  try {
    await server.listen({ host: env.API_HOST, port: env.API_PORT });
  } catch (error) {
    server.log.fatal({ error: describeError(error) }, 'could not start listening');
    process.exitCode = 1;
    await server.close();
  }
}

try {
  await start(loadApiEnv(process.env));
} catch (error) {
  if (!(error instanceof EnvError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
