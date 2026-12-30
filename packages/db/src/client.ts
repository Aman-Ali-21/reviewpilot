import type { InstallationEvent } from '@reviewpilot/core';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { applyInstallationEvent, type ApplyResult, type Delivery } from './installations.ts';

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
    close() {
      closing ??= pool.end();
      return closing;
    },
  };
}
