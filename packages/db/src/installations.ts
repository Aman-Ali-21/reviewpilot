import type { InstallationEvent, RepositoryRef } from '@reviewpilot/core';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { forgetDelivery, recordDelivery, type Delivery, type Transaction } from './deliveries.ts';
import { installations, repositories } from './schema.ts';

export type ApplyResult =
  | 'applied'
  /** This delivery was processed before, so nothing changed. */
  | 'duplicate'
  /** Nothing changed or was recorded, so the event can still be redelivered. */
  | 'unknown_installation';

const nextRevision = sql`${installations.revision} + 1`;

/** Records the delivery and applies its event together: either both happen or neither does. */
export function applyInstallationEvent(
  db: NodePgDatabase,
  delivery: Delivery,
  event: InstallationEvent,
): Promise<ApplyResult> {
  return db.transaction(async (tx) => {
    if (!(await recordDelivery(tx, delivery))) return 'duplicate';

    if (event.type === 'installation.created') {
      await createInstallation(tx, event);
      return 'applied';
    }

    // The lock makes events for one installation take turns.
    const [installation] = await tx
      .select({ id: installations.id })
      .from(installations)
      .where(eq(installations.githubInstallationId, event.githubInstallationId))
      .for('update');
    if (!installation) {
      // Creating it here could bring back data after an uninstall, if events arrive late.
      await forgetDelivery(tx, delivery);
      return 'unknown_installation';
    }

    await updateInstallation(tx, installation.id, event);
    return 'applied';
  });
}

export interface InstallationToSync {
  githubInstallationId: number;
  revision: number;
}

/** In random order, so that installations which keep failing do not hold up the others. */
export function listInstallationsToSync(
  db: NodePgDatabase,
  limit: number,
): Promise<InstallationToSync[]> {
  return db
    .select({
      githubInstallationId: installations.githubInstallationId,
      revision: installations.revision,
    })
    .from(installations)
    .where(and(installations.needsSync, isNull(installations.suspendedAt)))
    .orderBy(sql`random()`)
    .limit(limit);
}

/**
 * Makes the stored list equal to GitHub's. Returns false, and changes nothing, if an event
 * changed the installation after `installation` was read, because the list may be older.
 */
export function replaceRepositories(
  db: NodePgDatabase,
  installation: InstallationToSync,
  list: readonly RepositoryRef[],
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({ id: installations.id })
      .from(installations)
      .where(
        and(
          eq(installations.githubInstallationId, installation.githubInstallationId),
          eq(installations.revision, installation.revision),
        ),
      )
      .for('update');
    if (!current) return false;

    const ids = sql.param(list.map((repository) => repository.githubRepositoryId));
    await tx
      .delete(repositories)
      .where(
        and(
          eq(repositories.installationId, current.id),
          sql`${repositories.githubRepositoryId} <> ALL(${ids}::bigint[])`,
        ),
      );
    await saveRepositories(tx, current.id, list);
    await tx
      .update(installations)
      .set({ needsSync: false })
      .where(eq(installations.id, current.id));
    return true;
  });
}

async function createInstallation(
  tx: Transaction,
  event: Extract<InstallationEvent, { type: 'installation.created' }>,
): Promise<void> {
  // GitHub may leave out the list, and an event about a repository added since then may have
  // arrived first and been ignored. So the list is always fetched once.
  const values = { account: event.account, needsSync: true };
  const [installation] = await tx
    .insert(installations)
    .values({ githubInstallationId: event.githubInstallationId, ...values })
    .onConflictDoUpdate({
      target: installations.githubInstallationId,
      set: { ...values, suspendedAt: null, revision: nextRevision },
    })
    .returning({ id: installations.id });
  if (!installation) throw new Error('Postgres did not return the stored installation');
  await saveRepositories(tx, installation.id, event.repositories);
}

async function updateInstallation(
  tx: Transaction,
  id: number,
  event: Exclude<InstallationEvent, { type: 'installation.created' }>,
): Promise<void> {
  const thisInstallation = eq(installations.id, id);
  switch (event.type) {
    case 'installation.deleted':
      // Its repositories go with it: see the foreign key in schema.ts.
      await tx.delete(installations).where(thisInstallation);
      return;
    case 'installation.suspended':
      await tx
        .update(installations)
        .set({ suspendedAt: sql`now()` })
        .where(thisInstallation);
      return;
    case 'installation.unsuspended':
      await tx.update(installations).set({ suspendedAt: null }).where(thisInstallation);
      return;
    case 'repositories.changed':
      await tx
        .delete(repositories)
        .where(
          and(
            eq(repositories.installationId, id),
            sql`${repositories.githubRepositoryId} = ANY(${sql.param(event.removedIds)}::bigint[])`,
          ),
        );
      await saveRepositories(tx, id, event.added);
      // Only a full fetch from GitHub may clear the mark, so it is never set to false here.
      await tx
        .update(installations)
        .set({ revision: nextRevision, ...(event.listIncomplete ? { needsSync: true } : {}) })
        .where(thisInstallation);
      return;
  }
}

async function saveRepositories(
  tx: Transaction,
  installationId: number,
  list: readonly RepositoryRef[],
): Promise<void> {
  // Postgres rejects an upsert that names the same row twice.
  const unique = [...new Map(list.map((item) => [item.githubRepositoryId, item])).values()];
  // Sent as two arrays, because separate values would exceed Postgres's limit of 65,535.
  const ids = sql.param(unique.map((item) => item.githubRepositoryId));
  const names = sql.param(unique.map((item) => item.fullName));
  await tx.execute(sql`
    INSERT INTO repositories (installation_id, github_repository_id, full_name)
    SELECT ${installationId}::int, * FROM unnest(${ids}::bigint[], ${names}::text[])
    ON CONFLICT (github_repository_id) DO UPDATE
    SET installation_id = excluded.installation_id, full_name = excluded.full_name`);
}
