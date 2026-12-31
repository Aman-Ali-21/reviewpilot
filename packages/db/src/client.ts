import type { InstallationEvent, PullRequestEvent, RepositoryRef } from '@reviewpilot/core';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { deleteOldDeliveries, type Delivery } from './deliveries.ts';
import {
  applyInstallationEvent,
  listInstallationsToSync,
  replaceRepositories,
  type ApplyResult,
  type InstallationToSync,
} from './installations.ts';
import {
  claimRun,
  createReviewRun,
  finishRun,
  listUnfinishedRuns,
  ownsRun,
  releaseRun,
  replaceRun,
  type ClaimedRun,
  type CreateRunResult,
  type FinalState,
} from './review-runs.ts';

export interface DatabaseOptions {
  connectionString: string;
  /** Upper limit for opening a connection, and separately for each query. */
  timeoutMs: number;
  /**
   * Called when a connection breaks while nobody is using it, for example when
   * Postgres restarts. The pool replaces it, so this is for logging only.
   */
  onIdleError: (error: Error) => void;
}

export interface Database {
  /** Resolves when Postgres answers a query, and rejects otherwise. */
  ping(): Promise<void>;
  /** Records the delivery and applies its event together, at most once per delivery ID. */
  applyInstallationEvent(delivery: Delivery, event: InstallationEvent): Promise<ApplyResult>;
  /** Records the delivery, cancels runs of older commits, and stores a run for this one. */
  createReviewRun(
    delivery: Delivery,
    event: PullRequestEvent,
    promptVersion: string,
  ): Promise<CreateRunResult>;
  /** Marks a run as being worked on. Returns undefined if there is nothing left to do. */
  claimRun(id: number): Promise<ClaimedRun | undefined>;
  /** False once the run was cancelled, deleted or taken over by another worker. */
  ownsRun(run: ClaimedRun): Promise<boolean>;
  /** Puts a run back in the queue. Returns false if the caller no longer owns it. */
  releaseRun(run: ClaimedRun): Promise<boolean>;
  /** Returns false, and changes nothing, if the caller no longer owns the run. */
  finishRun(
    run: ClaimedRun,
    status: FinalState,
    details?: { reason?: string; githubReviewId?: number },
  ): Promise<boolean>;
  /** Cancels a run of an old commit and makes sure the current commit has one. */
  replaceRun(run: ClaimedRun, currentSha: string): Promise<{ runId: number | undefined }>;
  /** Runs that should have a job in the queue. */
  listUnfinishedRuns(olderThanSeconds: number): Promise<number[]>;
  /** Installations whose repository list must be fetched from GitHub. */
  listInstallationsToSync(limit: number): Promise<InstallationToSync[]>;
  /** Returns false, and changes nothing, if an event changed the installation meanwhile. */
  replaceRepositories(
    installation: InstallationToSync,
    list: readonly RepositoryRef[],
  ): Promise<boolean>;
  /** Returns how many were deleted. */
  deleteOldDeliveries(days: number): Promise<number>;
  /** Safe to call more than once. */
  close(): Promise<void>;
}

export function createDatabase(options: DatabaseOptions): Database {
  const pool = new Pool({
    connectionString: options.connectionString,
    connectionTimeoutMillis: options.timeoutMs,
    // Postgres stops a slow query itself, which leaves the connection usable. The second
    // limit is for a Postgres that no longer answers.
    statement_timeout: options.timeoutMs,
    query_timeout: options.timeoutMs + 500,
  });
  // Node ends the process on an 'error' event that has no listener.
  pool.on('error', (error) => {
    options.onIdleError(error);
  });

  const db = drizzle(pool);
  let closing: Promise<void> | undefined;

  return {
    async ping() {
      await pool.query('SELECT 1');
    },
    applyInstallationEvent: (delivery, event) => applyInstallationEvent(db, delivery, event),
    createReviewRun: (delivery, event, version) => createReviewRun(db, delivery, event, version),
    claimRun: (id) => claimRun(db, id),
    ownsRun: (run) => ownsRun(db, run),
    releaseRun: (run) => releaseRun(db, run),
    finishRun: (run, status, details) => finishRun(db, run, status, details),
    replaceRun: (run, currentSha) => replaceRun(db, run, currentSha),
    listUnfinishedRuns: (olderThanSeconds) => listUnfinishedRuns(db, olderThanSeconds),
    listInstallationsToSync: (limit) => listInstallationsToSync(db, limit),
    replaceRepositories: (installation, list) => replaceRepositories(db, installation, list),
    deleteOldDeliveries: (days) => deleteOldDeliveries(db, days),
    close() {
      closing ??= pool.end();
      return closing;
    },
  };
}
