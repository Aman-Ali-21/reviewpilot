const FIRST_DELAY_MS = 5_000;
const LONGEST_DELAY_MS = 5 * 60_000;

/**
 * Doubles the wait after each attempt. Up to half of it is random, so that many runs which
 * failed together do not all come back together.
 * @param attempt Starts at 1.
 * @param random From 0 up to 1, such as Math.random().
 */
export function retryDelayMs(attempt: number, random: number): number {
  const delay = Math.min(FIRST_DELAY_MS * 2 ** (attempt - 1), LONGEST_DELAY_MS);
  return Math.round(delay * (1 - random / 2));
}
