import { ReviewError, retryDelayMs } from '@reviewpilot/core';
import type { ClaimedRun, Database } from '@reviewpilot/db';
import { describeError } from '@reviewpilot/runtime';
import type { Logger } from 'pino';

export type ReviewOutcome =
  | { status: 'completed'; githubReviewId: number }
  | { status: 'skipped' | 'cancelled'; reason: string }
  /** The pull request has a newer commit. */
  | { status: 'outdated'; currentSha: string }
  /** The run was cancelled or taken over, so its state is no longer ours to change. */
  | { status: 'stopped' };

export interface ProcessorOptions {
  database: Pick<Database, 'claimRun' | 'finishRun' | 'releaseRun' | 'replaceRun'>;
  review: (run: ClaimedRun, log: Logger) => Promise<ReviewOutcome>;
  addToQueue: (runId: number) => void;
  log: Logger;
  random?: () => number;
}

/** Makes the queue's job function. It resolves to a delay if the run must be tried again. */
export function createRunProcessor(options: ProcessorOptions) {
  const { database, review, addToQueue, random = Math.random } = options;

  return async function processRun(runId: number): Promise<number | undefined> {
    const run = await database.claimRun(runId);
    if (!run) return undefined;
    const log = options.log.child({ runId, attempt: run.attempt });

    let outcome: ReviewOutcome;
    try {
      outcome = await review(run, log);
    } catch (error) {
      if (error instanceof ReviewError && !error.temporary) {
        log.error({ reason: error.reason }, 'run failed');
        await database.finishRun(run, 'failed', { reason: error.reason });
        return undefined;
      }
      // The next claim fails the run if it was the last attempt.
      const askedMs = error instanceof ReviewError ? (error.retryAfterMs ?? 0) : 0;
      const delayMs = Math.max(retryDelayMs(run.attempt, random()), askedMs);
      log.warn({ error: describeError(error), delayMs }, 'run will be tried again');
      return (await database.releaseRun(run)) ? delayMs : undefined;
    }

    log.info({ outcome: outcome.status }, 'run processed');
    switch (outcome.status) {
      case 'completed':
        await database.finishRun(run, 'completed', { githubReviewId: outcome.githubReviewId });
        break;
      case 'skipped':
      case 'cancelled':
        await database.finishRun(run, outcome.status, { reason: outcome.reason });
        break;
      case 'outdated': {
        const next = await database.replaceRun(run, outcome.currentSha);
        if (next.runId !== undefined) addToQueue(next.runId);
        break;
      }
      case 'stopped':
        break;
    }
    return undefined;
  };
}
