import { describe, expect, it } from 'vitest';
import { canTransition, isFinalState, RUN_STATES } from './run-state.ts';

// Written out in full, not derived from the implementation, so the two can disagree.
// Each row lists whether "from" may move to each state, in the order of `columns`.
const columns = ['queued', 'running', 'completed', 'failed', 'cancelled', 'skipped'] as const;
const expected = {
  queued: [false, true, false, true, true, true],
  running: [true, false, true, true, true, true],
  completed: [false, false, false, false, false, false],
  failed: [false, false, false, false, false, false],
  cancelled: [false, false, false, false, false, false],
  skipped: [false, false, false, false, false, false],
};

const pairs = columns.flatMap((from) =>
  columns.map((to, index) => ({ from, to, allowed: expected[from][index] })),
);

describe('run states', () => {
  it('covers exactly the states in the table', () => {
    expect([...RUN_STATES].sort()).toEqual([...columns].sort());
    expect(pairs).toHaveLength(36);
  });

  it.each(pairs)('$from to $to: $allowed', ({ from, to, allowed }) => {
    expect(canTransition(from, to)).toBe(allowed);
  });

  it.each([
    ['queued', false],
    ['running', false],
    ['completed', true],
    ['failed', true],
    ['cancelled', true],
    ['skipped', true],
  ] as const)('%s is final: %s', (state, final) => {
    expect(isFinalState(state)).toBe(final);
  });
});
