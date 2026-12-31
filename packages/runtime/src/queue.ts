import { setTimeout } from 'node:timers/promises';
import { DelayedError, Queue, Worker } from 'bullmq';

const GRACE_MS = 1_000;
const QUEUE_NAME = 'review-runs';

/** The queue holds only IDs. Everything about a run, including its state, is in Postgres. */
interface JobData {
  runId: number;
}

export interface RunQueue {
  /**
   * Adding a run that already has a job changes nothing. While Redis is down this waits, and
   * rejects when the queue is closed.
   */
  add(runId: number): Promise<void>;
  close(): Promise<void>;
}

export interface QueueOptions {
  redisUrl: string;
  /** Outages are left out, because connectRedis reports them. */
  onError: (error: Error) => void;
}

export function createRunQueue({ redisUrl, onError }: QueueOptions): RunQueue {
  const queue = new Queue<JobData>(QUEUE_NAME, { connection: { url: redisUrl } });
  queue.on('error', ignoreOutages(onError));
  return {
    async add(runId) {
      await queue.add(
        'review',
        { runId },
        // A finished job that stayed in Redis would block its ID from being added again.
        { jobId: `run-${String(runId)}`, removeOnComplete: true, removeOnFail: true },
      );
    },
    close: () => queue.close(),
  };
}

export interface RunConsumer {
  /** Lets current jobs finish. */
  close(): Promise<void>;
}

export interface ConsumerOptions extends QueueOptions {
  concurrency: number;
  /** Resolves to a number of milliseconds to run the job again after that time. */
  process: (runId: number) => Promise<number | undefined>;
  /** How long a job stays reserved for a worker that stopped responding. */
  lockMs?: number;
}

export function consumeRuns(options: ConsumerOptions): RunConsumer {
  const active = new Set<Promise<unknown>>();
  const lockMs = options.lockMs ?? 30_000;

  const worker = new Worker<JobData>(
    QUEUE_NAME,
    async (job, token) => {
      const work = options.process(job.data.runId);
      active.add(work);
      try {
        const retryAfterMs = await work;
        if (retryAfterMs === undefined) return;
        await job.moveToDelayed(Date.now() + retryAfterMs, token);
      } finally {
        active.delete(work);
      }
      // Tells BullMQ that the job was moved, and neither completed nor failed.
      throw new DelayedError();
    },
    {
      connection: { url: options.redisUrl },
      concurrency: options.concurrency,
      lockDuration: lockMs,
      stalledInterval: lockMs,
    },
  );
  worker.on('error', ignoreOutages(options.onError));
  worker.on('failed', (_job, error) => {
    options.onError(error);
  });

  return {
    async close() {
      // Pausing waits for current jobs and stores their result, but waits forever if Redis is
      // down. Then stop soon after the work itself is done: an unsaved result only means that
      // the job runs again, and finds its run finished.
      const stored = worker.pause().catch(options.onError);
      const workDone = Promise.allSettled(active).then(() => setTimeout(GRACE_MS));
      await Promise.race([stored, workDone]);
      await worker.close(true);
    },
  };
}

function ignoreOutages(onError: (error: Error) => void) {
  return (error: Error) => {
    // Node adds "syscall" to network errors.
    if (!('syscall' in error) && error.message !== 'Connection is closed.') onError(error);
  };
}
