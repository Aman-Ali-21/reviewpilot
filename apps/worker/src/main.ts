import { EnvError, loadWorkerEnv, type WorkerEnv } from '@reviewpilot/config';
import { connectRedis, describeError, handleShutdown } from '@reviewpilot/runtime';
import { pino } from 'pino';

const REDIS_TIMEOUT_MS = 2_000;

// Processes no jobs yet: the queue arrives in Phase 2. The open Redis connection
// keeps the process running until then.
function start(env: WorkerEnv): void {
  const log = pino({ level: env.LOG_LEVEL });
  const redis = connectRedis({
    url: env.REDIS_URL,
    timeoutMs: REDIS_TIMEOUT_MS,
    onConnected: () => {
      log.info('worker ready');
    },
    onConnectionLost: (error) => {
      log.warn({ error: describeError(error) }, 'Redis is unavailable, reconnecting');
    },
  });
  handleShutdown({
    log,
    close: () => {
      redis.close();
      return Promise.resolve();
    },
  });
}

try {
  start(loadWorkerEnv(process.env));
} catch (error) {
  if (!(error instanceof EnvError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
