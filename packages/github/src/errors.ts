import { ReviewError } from '@reviewpilot/core';
import { RequestError } from '@octokit/request-error';

// GitHub asks for at least this long when it does not say how long to wait.
const RATE_LIMIT_WAIT_MS = 60_000;

/**
 * Reduces any failed request to a fixed reason. The original error is dropped on purpose:
 * it carries the request, with its token, and GitHub's message, which can quote content.
 */
export function toReviewError(error: unknown, now = Date.now()): ReviewError {
  if (error instanceof ReviewError) return error;
  // Octokit reports a request that got no answer as a RequestError without a response.
  if (!(error instanceof RequestError) || !error.response) {
    return new ReviewError('github_unreachable', { temporary: true });
  }

  const { status, response } = error;
  if (status === 403 || status === 429) {
    const retryAfterMs = rateLimitWaitMs(response.headers, error.message, status, now);
    if (retryAfterMs !== undefined) {
      return new ReviewError('github_rate_limit', { temporary: true, retryAfterMs });
    }
    return new ReviewError('github_forbidden', { temporary: false });
  }
  if (status >= 500) return new ReviewError('github_unavailable', { temporary: true });
  // A new token can take a moment to be accepted everywhere.
  if (status === 401) return new ReviewError('github_unauthorized', { temporary: true });
  if (status === 404) return new ReviewError('github_not_found', { temporary: false });
  if (status === 422) return new ReviewError('github_rejected', { temporary: false });
  return new ReviewError('github_unexpected_status', { temporary: false });
}

/** Undefined if this is a refusal and not a rate limit. */
function rateLimitWaitMs(
  headers: Readonly<Record<string, string | number | undefined>>,
  message: string,
  status: number,
  now: number,
): number | undefined {
  const retryAfter = Number(headers['retry-after'] ?? Number.NaN);
  if (Number.isFinite(retryAfter)) return Math.max(retryAfter, 1) * 1_000;
  if (String(headers['x-ratelimit-remaining']) === '0') {
    const resetAt = Number(headers['x-ratelimit-reset'] ?? Number.NaN) * 1_000;
    // One more second, because the header has no fractions.
    return Number.isFinite(resetAt) ? Math.max(resetAt - now, 0) + 1_000 : RATE_LIMIT_WAIT_MS;
  }
  return status === 429 || /rate limit/i.test(message) ? RATE_LIMIT_WAIT_MS : undefined;
}
