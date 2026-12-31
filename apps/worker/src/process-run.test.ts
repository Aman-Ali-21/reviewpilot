import { ReviewError } from '@reviewpilot/core';
import type { ClaimedRun } from '@reviewpilot/db';
import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { createRunProcessor, type ProcessorOptions } from './process-run.ts';

const run: ClaimedRun = {
  id: 1,
  attempt: 2,
  githubInstallationId: 10,
  githubRepositoryId: 20,
  repositoryName: 'octo-org/web',
  prNumber: 7,
  headSha: 'a'.repeat(40),
};

function setup(review: ProcessorOptions['review']) {
  const database = {
    claimRun: vi.fn<() => Promise<ClaimedRun | undefined>>(() => Promise.resolve(run)),
    finishRun: vi.fn(() => Promise.resolve(true)),
    releaseRun: vi.fn(() => Promise.resolve(true)),
    replaceRun: vi.fn(() => Promise.resolve({ runId: 2 })),
  };
  const addToQueue = vi.fn();
  const log = pino({ level: 'silent' });
  const process = createRunProcessor({ database, review, addToQueue, log, random: () => 0 });
  return { process, database, addToQueue };
}

describe('processRun', () => {
  it.each([
    [{ status: 'completed', githubReviewId: 5 }, ['completed', { githubReviewId: 5 }]],
    [{ status: 'skipped', reason: 'closed' }, ['skipped', { reason: 'closed' }]],
  ] as const)('stores the outcome %o', async (outcome, expected) => {
    const { process, database } = setup(() => Promise.resolve(outcome));
    expect(await process(1)).toBeUndefined();
    expect(database.finishRun).toHaveBeenCalledExactlyOnceWith(run, ...expected);
  });

  it('replaces an outdated run and queues the new one', async () => {
    const { process, database, addToQueue } = setup(() =>
      Promise.resolve({ status: 'outdated', currentSha: 'b' }),
    );
    await process(1);
    expect(database.replaceRun).toHaveBeenCalledExactlyOnceWith(run, 'b');
    expect(addToQueue).toHaveBeenCalledExactlyOnceWith(2);
  });

  it('changes nothing when the run is no longer ours', async () => {
    const { process, database } = setup(() => Promise.resolve({ status: 'stopped' }));
    await process(1);
    expect(database.finishRun).not.toHaveBeenCalled();
  });

  it('does no work for a run that cannot be claimed', async () => {
    const review = vi.fn<ProcessorOptions['review']>();
    const { process, database } = setup(review);
    database.claimRun.mockResolvedValue(undefined);
    expect(await process(1)).toBeUndefined();
    expect(review).not.toHaveBeenCalled();
  });

  it('fails at once when trying again cannot help', async () => {
    const error = new ReviewError('no_permission', { temporary: false });
    const { process, database } = setup(() => Promise.reject(error));
    expect(await process(1)).toBeUndefined();
    expect(database.finishRun).toHaveBeenCalledWith(run, 'failed', { reason: 'no_permission' });
  });

  it.each([
    ['an unexpected error', new Error('socket closed'), 10_000],
    ['a short wait', new ReviewError('busy', { temporary: true, retryAfterMs: 1 }), 10_000],
    ['a long wait', new ReviewError('busy', { temporary: true, retryAfterMs: 60_000 }), 60_000],
  ])('puts the run back after %s', async (_name, error, delay) => {
    const { process, database } = setup(() => Promise.reject(error));
    expect(await process(1)).toBe(delay);
    expect(database.releaseRun).toHaveBeenCalledExactlyOnceWith(run);
    expect(database.finishRun).not.toHaveBeenCalled();
  });

  it('does not try again once the run was cancelled', async () => {
    const { process, database } = setup(() => Promise.reject(new Error('x')));
    database.releaseRun.mockResolvedValue(false);
    expect(await process(1)).toBeUndefined();
  });
});
