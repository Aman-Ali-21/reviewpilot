import type { NewReview, PullRequestRef } from '@reviewpilot/github';
import { describe, expect, it, vi } from 'vitest';
import { createReviewer } from './review.ts';

const headSha = 'a'.repeat(40);
const run = {
  id: 1,
  attempt: 1,
  githubInstallationId: 10,
  githubRepositoryId: 20,
  repositoryName: 'octo-org/web',
  prNumber: 7,
  headSha,
};

function setup() {
  const github = {
    getPullRequest: vi.fn(() => Promise.resolve({ open: true, headSha })),
    listChangedFiles: vi.fn(() =>
      Promise.resolve([{ path: 'logo.png' }, { path: 'a.ts', patch: '@@ -1 +1,2 @@\n x\n+y' }]),
    ),
    findOwnReview: vi.fn<(ref: PullRequestRef, text: string) => Promise<number | undefined>>(() =>
      Promise.resolve(undefined),
    ),
    postReview: vi.fn<(ref: PullRequestRef, review: NewReview) => Promise<number>>(() =>
      Promise.resolve(99),
    ),
  };
  const database = { ownsRun: vi.fn(() => Promise.resolve(true)) };
  return { github, database, review: createReviewer({ github, database }) };
}

describe('review', () => {
  it('comments on the first added line of the exact commit', async () => {
    const { github, review } = setup();
    expect(await review(run)).toEqual({ status: 'completed', githubReviewId: 99 });
    const posted = github.postReview.mock.calls[0]?.[1];
    expect(posted).toMatchObject({ headSha, comments: [{ path: 'a.ts', line: 2 }] });
    // The next attempt looks for the same text.
    expect(posted?.summary).toContain(github.findOwnReview.mock.calls[0]?.[1]);
    expect(github.findOwnReview.mock.calls[0]?.[1]).toContain(headSha);
  });

  it('does not post again when an earlier attempt already did', async () => {
    const { github, review } = setup();
    github.findOwnReview.mockResolvedValue(42);
    expect(await review(run)).toEqual({ status: 'completed', githubReviewId: 42 });
    expect(github.postReview).not.toHaveBeenCalled();
  });

  it.each([
    [
      { open: false, headSha },
      { status: 'cancelled', reason: 'closed' },
    ],
    [
      { open: true, headSha: 'b' },
      { status: 'outdated', currentSha: 'b' },
    ],
  ])('posts nothing for a pull request that is %o', async (pullRequest, outcome) => {
    const { github, review } = setup();
    github.getPullRequest.mockResolvedValue(pullRequest);
    expect(await review(run)).toEqual(outcome);
    expect(github.postReview).not.toHaveBeenCalled();
  });

  it('skips a pull request without added lines', async () => {
    const { github, review } = setup();
    github.listChangedFiles.mockResolvedValue([{ path: 'a.ts', patch: '@@ -1 +0,0 @@\n-x' }]);
    expect(await review(run)).toEqual({ status: 'skipped', reason: 'no_added_lines' });
  });

  it('stops when the run was cancelled just before posting', async () => {
    const { github, database, review } = setup();
    database.ownsRun.mockResolvedValue(false);
    expect(await review(run)).toEqual({ status: 'stopped' });
    expect(github.postReview).not.toHaveBeenCalled();
  });
});
