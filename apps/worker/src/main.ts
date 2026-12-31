import { EnvError, loadWorkerEnv, type WorkerEnv } from '@reviewpilot/config';
import { createDatabase } from '@reviewpilot/db';
import { createGitHubClient, readPrivateKey } from '@reviewpilot/github';
import {
  connectRedis,
  consumeRuns,
  createRunQueue,
  describeError,
  handleShutdown,
  type RunConsumer,
} from '@reviewpilot/runtime';
import { pino } from 'pino';
import { deleteOldData, syncRepositories } from './maintenance.ts';
import { createRunProcessor } from './process-run.ts';
import { repeat } from './repeat.ts';
import { createReviewer } from './review.ts';

const DEPENDENCY_TIMEOUT_MS = 2_000;
const GITHUB_TIMEOUT_MS = 10_000;
const CONCURRENCY = 2;
const SWEEP_INTERVAL_MS = 60_000;
const SYNC_INTERVAL_MS = 60_000;
const CLEANUP_INTERVAL_MS = 60 * 60_000;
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
  let consumer: RunConsumer | undefined;
  const tasks = [repeat('cleanup', CLEANUP_INTERVAL_MS, () => deleteOldData(database, log), log)];
  if (env.GITHUB_APP_ID !== undefined && env.GITHUB_PRIVATE_KEY_FILE !== undefined) {
    const github = createGitHubClient({
      appId: env.GITHUB_APP_ID,
      privateKey: readPrivateKey(env.GITHUB_PRIVATE_KEY_FILE),
      apiUrl: env.GITHUB_API_URL,
      timeoutMs: GITHUB_TIMEOUT_MS,
    });
    const review = createReviewer({ github, database });
    consumer = consumeRuns({
      ...queueOptions,
      concurrency: CONCURRENCY,
      process: createRunProcessor({ database, review, addToQueue, log }),
    });
    tasks.push(
      repeat('sync', SYNC_INTERVAL_MS, () => syncRepositories(database, github, log), log),
    );
  } else {
    log.warn('no GitHub App is configured, so runs stay in the queue');
  }

  // A run can lose its job: the API may stop before adding it, or Redis may be down. Adding
  // a job that already exists changes nothing, so this needs no check of its own.
  // While Redis is down, add() waits, so the jobs are there as soon as Redis is.
  tasks.push(
    repeat(
      'sweep',
      SWEEP_INTERVAL_MS,
      async () => {
        for (const runId of await database.listUnfinishedRuns(SWEEP_AFTER_SECONDS)) {
          await queue.add(runId);
        }
      },
      log,
    ),
  );

  handleShutdown({
    log,
    close: async () => {
      await Promise.all([consumer?.close(), queue.close(), ...tasks.map((task) => task.stop())]);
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
