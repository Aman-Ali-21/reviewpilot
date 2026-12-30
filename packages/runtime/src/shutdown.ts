import { describeError } from './describe-error.ts';

const SHUTDOWN_TIMEOUT_MS = 10_000;

export interface ShutdownOptions {
  log: {
    info(details: object, message: string): void;
    error(details: object, message: string): void;
  };
  /** Finishes current work and closes every connection, so the process can end by itself. */
  close: () => Promise<void>;
}

/** Closes the app once when the host (SIGTERM) or Ctrl+C (SIGINT) asks it to stop. */
export function handleShutdown({ log, close }: ShutdownOptions): void {
  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info({ signal }, 'shutting down');
    // Stuck work must not block a deploy. unref() lets a clean exit happen sooner.
    setTimeout(() => {
      log.error({ timeoutMs: SHUTDOWN_TIMEOUT_MS }, 'shutdown timed out');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();
    close().catch((error: unknown) => {
      log.error({ error: describeError(error) }, 'shutdown failed');
      process.exitCode = 1;
    });
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
