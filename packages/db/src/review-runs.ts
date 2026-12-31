import { canTransition, RUN_STATES, type PullRequestEvent, type RunState } from '@reviewpilot/core';
import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { forgetDelivery, recordDelivery, type Delivery, type Transaction } from './deliveries.ts';
import { installations, repositories, reviewRuns } from './schema.ts';

export const MAX_ATTEMPTS = 5;

export type FinalState = 'completed' | 'failed' | 'cancelled' | 'skipped';

export type CreateRunResult =
  | { status: 'created'; runId: number }
  /** This delivery was processed before. */
  | { status: 'duplicate' }
  /** This commit already has a run. */
  | { status: 'exists' }
  /** Nothing was recorded, so the event can still be redelivered. */
  | { status: 'unknown_installation' | 'suspended' };

/** A run that one worker is working on. */
export interface ClaimedRun {
  id: number;
  /** Goes up each time a worker claims the run, so an older claim stops counting. */
  attempt: number;
  githubInstallationId: number;
  githubRepositoryId: number;
  repositoryName: string;
  prNumber: number;
  headSha: string;
}

type RunClaim = Pick<ClaimedRun, 'id' | 'attempt'>;

const UNFINISHED = ['queued', 'running'] as const;

export function createReviewRun(
  db: NodePgDatabase,
  delivery: Delivery,
  event: PullRequestEvent,
  promptVersion: string,
): Promise<CreateRunResult> {
  return db.transaction(async (tx) => {
    if (!(await recordDelivery(tx, delivery))) return { status: 'duplicate' };

    // The lock makes events for one repository take turns.
    const [repository] = await tx
      .select({ id: repositories.id, suspendedAt: installations.suspendedAt })
      .from(repositories)
      .innerJoin(installations, eq(installations.id, repositories.installationId))
      .where(
        and(
          eq(repositories.githubRepositoryId, event.githubRepositoryId),
          eq(installations.githubInstallationId, event.githubInstallationId),
        ),
      )
      .for('update', { of: repositories });
    if (!repository || repository.suspendedAt) {
      await forgetDelivery(tx, delivery);
      return { status: repository ? 'suspended' : 'unknown_installation' };
    }

    // Repositories can be renamed without an event ReviewPilot listens to.
    await tx
      .update(repositories)
      .set({ fullName: event.repositoryName })
      .where(eq(repositories.id, repository.id));

    const runId = await startRunForCommit(tx, {
      repositoryId: repository.id,
      prNumber: event.prNumber,
      headSha: event.headSha,
      promptVersion,
    });
    return runId === undefined ? { status: 'exists' } : { status: 'created', runId };
  });
}

/** Marks the run as being worked on. Returns undefined if there is nothing left to do. */
export function claimRun(db: NodePgDatabase, id: number): Promise<ClaimedRun | undefined> {
  return db.transaction(async (tx) => {
    // A run that is already running belonged to a worker that stopped: the queue gives a
    // job to one worker at a time. Claiming it again takes it over.
    const unfinished = and(eq(reviewRuns.id, id), inArray(reviewRuns.status, UNFINISHED));
    const [claimed] = await tx
      .update(reviewRuns)
      .set({
        status: 'running',
        attempts: sql`${reviewRuns.attempts} + 1`,
        startedAt: sql`coalesce(${reviewRuns.startedAt}, now())`,
      })
      .where(and(unfinished, lt(reviewRuns.attempts, MAX_ATTEMPTS)))
      .returning();
    if (!claimed) {
      await tx
        .update(reviewRuns)
        .set({ status: 'failed', reason: 'too_many_attempts', finishedAt: sql`now()` })
        .where(and(unfinished, gte(reviewRuns.attempts, MAX_ATTEMPTS)));
      return undefined;
    }

    const [repository] = await tx
      .select({
        githubInstallationId: installations.githubInstallationId,
        githubRepositoryId: repositories.githubRepositoryId,
        repositoryName: repositories.fullName,
      })
      .from(repositories)
      .innerJoin(installations, eq(installations.id, repositories.installationId))
      .where(eq(repositories.id, claimed.repositoryId));
    if (!repository) return undefined;
    const { attempts: attempt, prNumber, headSha } = claimed;
    return { id, attempt, prNumber, headSha, ...repository };
  });
}

/** False once the run was cancelled, deleted or taken over. */
export async function ownsRun(db: NodePgDatabase, run: RunClaim): Promise<boolean> {
  const rows = await db.select({ id: reviewRuns.id }).from(reviewRuns).where(owned(run));
  return rows.length > 0;
}

/** Puts the run back in the queue. Returns false if the caller no longer owns it. */
export function releaseRun(db: NodePgDatabase, run: RunClaim): Promise<boolean> {
  return changeOwnedRun(db, run, { status: 'queued' });
}

/** Returns false, and changes nothing, if the caller no longer owns the run. */
export function finishRun(
  db: NodePgDatabase | Transaction,
  run: RunClaim,
  status: FinalState,
  details: { reason?: string; githubReviewId?: number } = {},
): Promise<boolean> {
  return changeOwnedRun(db, run, { status, ...details, finishedAt: sql`now()` });
}

/**
 * For a run whose pull request has moved on: cancels it, and makes sure the current commit
 * has a run. Late webhooks can otherwise leave the newest commit without one.
 */
export function replaceRun(
  db: NodePgDatabase,
  run: RunClaim,
  currentSha: string,
): Promise<{ runId: number | undefined }> {
  return db.transaction(async (tx) => {
    const [old] = await tx.select().from(reviewRuns).where(owned(run));
    if (!old) return { runId: undefined };
    await tx
      .select({ id: repositories.id })
      .from(repositories)
      .where(eq(repositories.id, old.repositoryId))
      .for('update');
    // Another event may have changed the run while this waited for the lock.
    if (!(await finishRun(tx, run, 'cancelled', { reason: 'newer_commit' }))) {
      return { runId: undefined };
    }
    const { repositoryId, prNumber, promptVersion } = old;
    const next = { repositoryId, prNumber, promptVersion, headSha: currentSha };
    return { runId: await startRunForCommit(tx, next) };
  });
}

/** Runs that should have a job in the queue. The newest ones may not have been added yet. */
export async function listUnfinishedRuns(
  db: NodePgDatabase,
  olderThanSeconds: number,
): Promise<number[]> {
  const rows = await db
    .select({ id: reviewRuns.id })
    .from(reviewRuns)
    .where(
      and(
        inArray(reviewRuns.status, UNFINISHED),
        lt(reviewRuns.createdAt, sql`now() - make_interval(secs => ${olderThanSeconds})`),
      ),
    )
    .orderBy(reviewRuns.id)
    .limit(1_000);
  return rows.map(({ id }) => id);
}

/** Cancels runs of older commits. Returns undefined if this commit already has a run. */
async function startRunForCommit(
  tx: Transaction,
  run: { repositoryId: number; prNumber: number; headSha: string; promptVersion: string },
): Promise<number | undefined> {
  await tx
    .update(reviewRuns)
    .set({ status: 'cancelled', reason: 'newer_commit', finishedAt: sql`now()` })
    .where(
      and(
        eq(reviewRuns.repositoryId, run.repositoryId),
        eq(reviewRuns.prNumber, run.prNumber),
        sql`${reviewRuns.headSha} <> ${run.headSha}`,
        inArray(reviewRuns.status, UNFINISHED),
      ),
    );
  const [created] = await tx
    .insert(reviewRuns)
    .values(run)
    .onConflictDoNothing()
    .returning({ id: reviewRuns.id });
  return created?.id;
}

function owned(run: RunClaim) {
  return and(
    eq(reviewRuns.id, run.id),
    eq(reviewRuns.attempts, run.attempt),
    eq(reviewRuns.status, 'running'),
  );
}

async function changeOwnedRun(
  db: NodePgDatabase | Transaction,
  run: RunClaim,
  change: Partial<Omit<typeof reviewRuns.$inferInsert, 'finishedAt'>> & {
    status: RunState;
    finishedAt?: ReturnType<typeof sql>;
  },
): Promise<boolean> {
  const allowedFrom = RUN_STATES.filter((from) => canTransition(from, change.status));
  const changed = await db
    .update(reviewRuns)
    .set(change)
    .where(and(owned(run), inArray(reviewRuns.status, allowedFrom)))
    .returning({ id: reviewRuns.id });
  return changed.length > 0;
}
