import { expect, it } from 'vitest';

// Proves that CI rejects a failing test. This branch is never merged.
it('fails on purpose', () => {
  expect('red').toBe('green');
});
