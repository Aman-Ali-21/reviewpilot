/**
 * Picks the parts of an error that are safe to log. Client libraries attach extra
 * fields: ioredis, for example, puts the failed command on the error, and for AUTH
 * that includes the password.
 */
export function describeError(error: unknown): { name: string; code?: string; message: string } {
  if (!(error instanceof Error)) return { name: 'UnknownError', message: 'not an Error object' };
  const code = 'code' in error && typeof error.code === 'string' ? { code: error.code } : {};
  // Connecting to a host with several addresses fails with an empty message.
  return { name: error.name, ...code, message: error.message || 'no message' };
}
