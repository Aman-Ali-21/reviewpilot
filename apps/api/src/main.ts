import { PROMPT_VERSION } from '@reviewpilot/core';
import { EnvError, loadApiEnv, type ApiEnv } from '@reviewpilot/config';
import { createDatabase } from '@reviewpilot/db';
import { connectRedis, describeError, handleShutdown } from '@reviewpilot/runtime';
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
  const server = buildServer({
    logLevel: env.LOG_LEVEL,
    checks: { postgres: () => database.ping(), redis: () => redis.ping() },
    webhooks: {
      secret: env.GITHUB_WEBHOOK_SECRET,
      applyInstallationEvent: (delivery, event) => database.applyInstallationEvent(delivery, event),
      createReviewRun: (delivery, event) =>
        database.createReviewRun(delivery, event, PROMPT_VERSION),
    },
  });
  // Runs after the last request has finished, so requests never lose their connections.
  server.addHook('onClose', async () => {
    redis.close();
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
