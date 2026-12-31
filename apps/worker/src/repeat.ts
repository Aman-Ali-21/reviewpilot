import { describeError } from '@reviewpilot/runtime';
import type { Logger } from 'pino';

/** Runs a task now and then again after each pause. One failure does not stop the next run. */
export function repeat(
  name: string,
  intervalMs: number,
  task: () => Promise<void>,
  log: Logger,
): { stop(): Promise<void> } {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let current: Promise<void>;

  const runOnce = async () => {
    try {
      await task();
    } catch (error) {
      log.warn({ task: name, error: describeError(error) }, 'background task failed');
    }
    // Waiting for the end of one run keeps two from overlapping.
    if (!stopped) timer = setTimeout(start, intervalMs);
  };
  const start = () => {
    current = runOnce();
  };
  current = runOnce();

  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await current;
    },
  };
}
