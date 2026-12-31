import { describe, expect, it } from 'vitest';
import { retryDelayMs } from './retry-delay.ts';

describe('retryDelayMs', () => {
  it('doubles, up to five minutes', () => {
    expect([1, 2, 3, 4].map((n) => retryDelayMs(n, 0))).toEqual([5_000, 10_000, 20_000, 40_000]);
    expect(retryDelayMs(50, 0)).toBe(300_000);
  });

  it('takes away at most half at random', () => {
    expect(retryDelayMs(1, 0.5)).toBe(3_750);
    expect(retryDelayMs(1, 1)).toBe(2_500);
  });
});
