import { Pool } from 'pg';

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
  /** Safe to call more than once. */
  close(): Promise<void>;
}

export function createDatabase(options: DatabaseOptions): Database {
  const pool = new Pool({
    connectionString: options.connectionString,
    connectionTimeoutMillis: options.timeoutMs,
    query_timeout: options.timeoutMs,
  });
  // Node ends the process on an 'error' event that has no listener.
  pool.on('error', (error) => {
    options.onIdleError(error);
  });

  let closing: Promise<void> | undefined;

  return {
    async ping() {
      await pool.query('SELECT 1');
    },
    close() {
      closing ??= pool.end();
      return closing;
    },
  };
}
