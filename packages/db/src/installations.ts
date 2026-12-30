import type { InstallationEvent, RepositoryRef } from '@reviewpilot/core';
import { and, eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { installations, repositories, webhookDeliveries } from './schema.ts';

export interface Delivery {
  /** The X-GitHub-Delivery header. A redelivery keeps the same ID. */
  deliveryId: string;
  eventName: string;
}

export type ApplyResult =
  | 'applied'
  /** This delivery was processed before, so nothing changed. */
  | 'duplicate'
  /** Nothing changed or was recorded, so the event can still be redelivered. */
  | 'unknown_installation';

type Transaction = Parameters<Parameters<NodePgDatabase['transaction']>[0]>[0];

/** Records the delivery and applies its event together: either both happen or neither does. */
export function applyInstallationEvent(
  db: NodePgDatabase,
  delivery: Delivery,
  event: InstallationEvent,
): Promise<ApplyResult> {
  return db.transaction(async (tx) => {
    // If the same delivery is being processed elsewhere, this waits for that to finish.
    const recorded = await tx
      .insert(webhookDeliveries)
      .values({ deliveryId: delivery.deliveryId, event: delivery.eventName })
      .onConflictDoNothing()
      .returning({ deliveryId: webhookDeliveries.deliveryId });
    if (recorded.length === 0) return 'duplicate';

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
      await tx
        .delete(webhookDeliveries)
        .where(eq(webhookDeliveries.deliveryId, delivery.deliveryId));
      return 'unknown_installation';
    }

    await updateInstallation(tx, installation.id, event);
    return 'applied';
  });
}

async function createInstallation(
  tx: Transaction,
  event: Extract<InstallationEvent, { type: 'installation.created' }>,
): Promise<void> {
  const values = { account: event.account, needsSync: event.listIncomplete };
  const [installation] = await tx
    .insert(installations)
    .values({ githubInstallationId: event.githubInstallationId, ...values })
    .onConflictDoUpdate({
      target: installations.githubInstallationId,
      set: { ...values, suspendedAt: null },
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
      if (event.listIncomplete) {
        await tx.update(installations).set({ needsSync: true }).where(thisInstallation);
      }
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
