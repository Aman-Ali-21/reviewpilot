import { eq, lt, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { webhookDeliveries } from './schema.ts';

export interface Delivery {
  /** The X-GitHub-Delivery header. A redelivery keeps the same ID. */
  deliveryId: string;
  eventName: string;
}

export type Transaction = Parameters<Parameters<NodePgDatabase['transaction']>[0]>[0];

/**
 * Returns false if this delivery was processed before. If the same delivery is being
 * processed elsewhere, this waits for that to finish.
 */
export async function recordDelivery(tx: Transaction, delivery: Delivery): Promise<boolean> {
  const recorded = await tx
    .insert(webhookDeliveries)
    .values({ deliveryId: delivery.deliveryId, event: delivery.eventName })
    .onConflictDoNothing()
    .returning({ deliveryId: webhookDeliveries.deliveryId });
  return recorded.length > 0;
}

/** For a delivery that changed nothing, so that it can still be redelivered later. */
export async function forgetDelivery(tx: Transaction, delivery: Delivery): Promise<void> {
  await tx.delete(webhookDeliveries).where(eq(webhookDeliveries.deliveryId, delivery.deliveryId));
}

/** Returns how many were deleted. GitHub only redelivers for 3 days, so keep far more. */
export async function deleteOldDeliveries(db: NodePgDatabase, days: number): Promise<number> {
  const result = await db
    .delete(webhookDeliveries)
    .where(lt(webhookDeliveries.receivedAt, sql`now() - make_interval(days => ${days})`));
  return result.rowCount ?? 0;
}
