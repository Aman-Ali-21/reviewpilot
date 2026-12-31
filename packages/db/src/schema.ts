import type { RunState } from '@reviewpilot/core';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// After changing this file, run `pnpm db:generate` and commit the new migration.

// GitHub's IDs outgrow 32 bits but stay far below the largest exact JavaScript number.
const githubId = (name: string) => bigint(name, { mode: 'number' });
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const installations = pgTable('installations', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  githubInstallationId: githubId('github_installation_id').notNull().unique(),
  account: text('account').notNull(),
  suspendedAt: timestamp('suspended_at', { withTimezone: true }),
  /** The stored repository list may be out of date and must be fetched from GitHub again. */
  needsSync: boolean('needs_sync').notNull().default(false),
  /** Goes up with every event that changes the list, so a fetched list that is too old is noticed. */
  revision: integer('revision').notNull().default(0),
  createdAt: createdAt(),
});

export const repositories = pgTable(
  'repositories',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    installationId: integer('installation_id')
      .notNull()
      .references(() => installations.id, { onDelete: 'cascade' }),
    githubRepositoryId: githubId('github_repository_id').notNull().unique(),
    fullName: text('full_name').notNull(),
    createdAt: createdAt(),
  },
  // Postgres does not index foreign keys itself. Deleting an installation needs this.
  (table) => [index('repositories_installation_id_idx').on(table.installationId)],
);

export const reviewRuns = pgTable(
  'review_runs',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    repositoryId: integer('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    prNumber: integer('pr_number').notNull(),
    headSha: text('head_sha').notNull(),
    promptVersion: text('prompt_version').notNull(),
    status: text('status').$type<RunState>().notNull().default('queued'),
    /** Why the run did not complete: a short fixed code, never an error message. */
    reason: text('reason'),
    /** How often a worker started this run. Also shows whether a worker still owns it. */
    attempts: integer('attempts').notNull().default(0),
    githubReviewId: githubId('github_review_id'),
    createdAt: createdAt(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (table) => [
    check(
      'review_runs_status_check',
      sql`${table.status} IN ('queued', 'running', 'completed', 'failed', 'cancelled', 'skipped')`,
    ),
    // A commit is reviewed once, unless its run failed or was cancelled.
    uniqueIndex('review_runs_once_per_commit')
      .on(table.repositoryId, table.prNumber, table.headSha, table.promptVersion)
      .where(sql`${table.status} NOT IN ('failed', 'cancelled')`),
    index('review_runs_pull_request_idx').on(table.repositoryId, table.prNumber),
  ],
);

/** Remembers processed webhooks, so a redelivery is recognised. Holds no account data. */
export const webhookDeliveries = pgTable('webhook_deliveries', {
  deliveryId: text('delivery_id').primaryKey(),
  event: text('event').notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
});
