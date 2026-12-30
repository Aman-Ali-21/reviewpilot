import { bigint, boolean, index, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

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

/** Remembers processed webhooks, so a redelivery is recognised. Holds no account data. */
export const webhookDeliveries = pgTable('webhook_deliveries', {
  deliveryId: text('delivery_id').primaryKey(),
  event: text('event').notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
});
