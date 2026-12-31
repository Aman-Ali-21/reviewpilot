/** A review could not be finished. Anything else that is thrown counts as temporary. */
export class ReviewError extends Error {
  override readonly name = 'ReviewError';
  /** A short fixed code that is stored and logged. */
  readonly reason: string;
  readonly temporary: boolean;
  /** How long the other side asked to wait. */
  readonly retryAfterMs: number | undefined;

  constructor(reason: string, options: { temporary: boolean; retryAfterMs?: number | undefined }) {
    super(reason);
    this.reason = reason;
    this.temporary = options.temporary;
    this.retryAfterMs = options.retryAfterMs;
  }
}
