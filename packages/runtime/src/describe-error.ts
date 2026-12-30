const MAX_CAUSES = 5;

/**
 * Picks the parts of an error that are safe to log. Client libraries attach extra
 * fields: ioredis, for example, puts the failed command on the error, and for AUTH
 * that includes the password. Wrappers can be as bad: Drizzle's message quotes every
 * value of the failed query, so this describes the original error instead.
 */
export function describeError(error: unknown): { name: string; code?: string; message: string } {
  if (!(error instanceof Error)) return { name: 'UnknownError', message: 'not an Error object' };
  let original = error;
  for (let depth = 0; depth < MAX_CAUSES && original.cause instanceof Error; depth += 1) {
    original = original.cause;
  }
  const code =
    'code' in original && typeof original.code === 'string' ? { code: original.code } : {};
  // Connecting to a host with several addresses fails with an empty message.
  return { name: original.name, ...code, message: original.message || 'no message' };
}
