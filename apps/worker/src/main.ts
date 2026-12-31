import { EnvError, loadWorkerEnv, type WorkerEnv } from '@reviewpilot/config';
import { createDatabase } from '@reviewpilot/db';
import {
  connectRedis,
  consumeRuns,
  createRunQueue,
  describeError,
  handleShutdown,
} from '@reviewpilot/runtime';
import { pino } from 'pino';
import { createRunProcessor } from './process-run.ts';
import { repeat } from './repeat.ts';

const DEPENDENCY_TIMEOUT_MS = 2_000;
const CONCURRENCY = 2;
const SWEEP_INTERVAL_MS = 60_000;
// Leaves the API time to add the job itself.
const SWEEP_AFTER_SECONDS = 30;

function start(env: WorkerEnv): void {
  const log = pino({ level: env.LOG_LEVEL });
  const redis = connectRedis({
    url: env.REDIS_URL,
    timeoutMs: DEPENDENCY_TIMEOUT_MS,
    onConnected: () => {
      log.info('worker ready');
    },
    onConnectionLost: (error) => {
      log.warn({ error: describeError(error) }, 'Redis is unavailable, reconnecting');
    },
  });
  const database = createDatabase({
    connectionString: env.DATABASE_URL,
    timeoutMs: DEPENDENCY_TIMEOUT_MS,
    onIdleError: (error) => {
      log.warn({ error: describeError(error) }, 'lost an idle Postgres connection');
    },
  });

  const queueOptions = {
    redisUrl: env.REDIS_URL,
    onError: (error: Error) => {
      log.error({ error: describeError(error) }, 'queue error');
    },
  };
  const queue = createRunQueue(queueOptions);
  const addToQueue = (runId: number) => {
    queue.add(runId).catch((error: unknown) => {
      log.warn({ runId, error: describeError(error) }, 'run not queued yet');
    });
  };
  const consumer = consumeRuns({
    ...queueOptions,
    concurrency: CONCURRENCY,
    process: createRunProcessor({
      database,
      // Posting the comment arrives in Task 5.
      review: () => Promise.resolve({ status: 'skipped', reason: 'not_implemented' }),
      addToQueue,
      log,
    }),
  });

  // A run can lose its job: the API may stop before adding it, or Redis may be down. Adding
  // a job that already exists changes nothing, so this needs no check of its own.
  // While Redis is down, add() waits, so the jobs are there as soon as Redis is.
  const sweep = repeat(
    'sweep',
    SWEEP_INTERVAL_MS,
    async () => {
      for (const runId of await database.listUnfinishedRuns(SWEEP_AFTER_SECONDS)) {
        await queue.add(runId);
      }
    },
    log,
  );

  handleShutdown({
    log,
    close: async () => {
      await Promise.all([consumer.close(), queue.close(), sweep.stop()]);
      redis.close();
      await database.close();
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
