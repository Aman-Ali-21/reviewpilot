export const RUN_STATES = [
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
  'skipped',
] as const;

export type RunState = (typeof RUN_STATES)[number];

const NEXT_STATES: Readonly<Record<RunState, readonly RunState[]>> = {
  // A queued run can fail without starting, for example when it cannot be picked up at all.
  queued: ['running', 'failed', 'cancelled', 'skipped'],
  // Going back to queued is a retry after a temporary error.
  running: ['queued', 'completed', 'failed', 'cancelled', 'skipped'],
  completed: [],
  failed: [],
  cancelled: [],
  skipped: [],
};

export function canTransition(from: RunState, to: RunState): boolean {
  return NEXT_STATES[from].includes(to);
}

/** A run in a final state never changes again. */
export function isFinalState(state: RunState): boolean {
  return NEXT_STATES[state].length === 0;
}
