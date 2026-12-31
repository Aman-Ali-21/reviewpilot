import { firstAddedLine, PROMPT_VERSION } from '@reviewpilot/core';
import type { ClaimedRun, Database } from '@reviewpilot/db';
import type { GitHubClient } from '@reviewpilot/github';
import type { ReviewOutcome } from './process-run.ts';

export interface ReviewerOptions {
  github: Omit<GitHubClient, 'listRepositories'>;
  database: Pick<Database, 'ownsRun'>;
}

/** Posts a fixed comment on the first added line. Real reviews replace it in Phase 3. */
export function createReviewer({ github, database }: ReviewerOptions) {
  return async function review(run: ClaimedRun): Promise<ReviewOutcome> {
    const pullRequest = await github.getPullRequest(run);
    // Not "skipped": that would block a new run if the pull request is opened again.
    if (!pullRequest.open) return { status: 'cancelled', reason: 'closed' };
    if (pullRequest.headSha !== run.headSha) {
      return { status: 'outdated', currentSha: pullRequest.headSha };
    }

    const place = firstAddedLine(await github.listChangedFiles(run));
    if (!place) return { status: 'skipped', reason: 'no_added_lines' };

    // GitHub cannot tell a repeated request from a new one. If an earlier attempt stopped
    // after posting, its review is found by this text, which GitHub does not display.
    const marker = `<!-- reviewpilot ${PROMPT_VERSION} ${run.headSha} -->`;
    const posted = await github.findOwnReview(run, marker);
    if (posted !== undefined) return { status: 'completed', githubReviewId: posted };

    // As late as possible, because a new commit may have cancelled the run meanwhile.
    if (!(await database.ownsRun(run))) return { status: 'stopped' };

    const githubReviewId = await github.postReview(run, {
      headSha: run.headSha,
      summary: `ReviewPilot is connected. This is a test, not a review.\n\n${marker}`,
      comments: [{ ...place, body: 'Test comment on the first added line.' }],
    });
    return { status: 'completed', githubReviewId };
  };
}
