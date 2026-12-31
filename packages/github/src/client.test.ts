import { inspect } from 'node:util';
import { ReviewError } from '@reviewpilot/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FAKE_TOKEN, makePrivateKey, startFakeGitHub } from '../../../tests/helpers/fake-github.ts';
import { createGitHubClient, type GitHubClient } from './client.ts';

const ref = {
  githubInstallationId: 5001,
  githubRepositoryId: 9001,
  repositoryName: 'octo-org/web',
  prNumber: 7,
};

describe('the GitHub client', () => {
  let github: Awaited<ReturnType<typeof startFakeGitHub>>;
  let client: GitHubClient;
  let privateKey: string;

  const connect = (apiUrl = github.url) =>
    createGitHubClient({ appId: '42', privateKey, apiUrl, timeoutMs: 300 });
  async function failure(
    action: Promise<unknown> = client.getPullRequest(ref),
  ): Promise<ReviewError> {
    const error: unknown = await action.then(
      () => undefined,
      (reason: unknown) => reason,
    );
    if (!(error instanceof ReviewError)) throw new Error('Expected a ReviewError');
    return error;
  }

  beforeAll(() => {
    privateKey = makePrivateKey();
  });
  beforeEach(async () => {
    github = await startFakeGitHub();
    client = connect();
  });
  afterEach(async () => {
    await github.stop();
  });

  it('asks for a token for one repository with few permissions, and reuses it', async () => {
    expect(await client.getPullRequest(ref)).toEqual({ open: true, headSha: 'a'.repeat(40) });
    github.state.pullRequest.state = 'closed';
    expect((await client.getPullRequest(ref)).open).toBe(false);
    expect(github.state.tokenRequests).toEqual([
      { repository_ids: [9001], permissions: { contents: 'read', pull_requests: 'write' } },
    ]);
  });

  it.each([99, 100, 250])('reads all %i changed files', async (count) => {
    github.state.files = Array.from({ length: count }, (_, i) => ({ filename: `${String(i)}.ts` }));
    const files = await client.listChangedFiles(ref);
    expect(files).toHaveLength(count);
    expect(files.at(-1)?.path).toBe(`${String(count - 1)}.ts`);
  });

  it('finds only reviews by the App itself, on any page', async () => {
    const other = { id: 1, body: 'marker', user: { login: 'someone' } };
    github.state.reviews = [{ ...other, user: null }, ...Array.from({ length: 120 }, () => other)];
    expect(await client.findOwnReview(ref, 'marker')).toBeUndefined();
    github.state.reviews.push({ ...other, id: 9, user: { login: 'reviewpilot-example[bot]' } });
    expect(await client.findOwnReview(ref, 'marker')).toBe(9);
    expect(await client.findOwnReview(ref, 'another marker')).toBeUndefined();
  });

  it('posts a review for an exact commit and line', async () => {
    const comments = [{ path: 'src/a.ts', line: 12, body: 'Hello' }];
    expect(await client.postReview(ref, { headSha: 'abc', summary: 'Summary', comments })).toBe(1);
    expect(github.state.reviews[0]).toMatchObject({
      commit_id: 'abc',
      event: 'COMMENT',
      body: 'Summary',
      comments: [{ path: 'src/a.ts', line: 12, side: 'RIGHT', body: 'Hello' }],
    });
  });

  it.each([0, 100, 230])(
    'lists all %i repositories, with a token that can only read names',
    async (count) => {
      github.state.repositories = Array.from({ length: count }, (_, i) => ({
        id: i + 1,
        full_name: `octo-org/${String(i)}`,
      }));
      const list = await client.listRepositories(5001);
      expect(list).toHaveLength(count);
      expect(github.state.tokenRequests).toEqual([{ permissions: { metadata: 'read' } }]);
    },
  );

  it('refuses a repository list that is not complete', async () => {
    const body = { total_count: 2, repositories: [{ id: 1, full_name: 'octo-org/web' }] };
    github.state.intercept = (request) =>
      request.startsWith('GET /installation') ? { status: 200, body } : undefined;
    expect(await failure(client.listRepositories(5001))).toMatchObject({
      reason: 'github_incomplete_list',
      temporary: true,
    });
  });

  it.each([
    [500, 'github_unavailable', true],
    [503, 'github_unavailable', true],
    [401, 'github_unauthorized', true],
    [403, 'github_forbidden', false],
    [404, 'github_not_found', false],
    [422, 'github_rejected', false],
    [418, 'github_unexpected_status', false],
  ])('turns status %i into %s, temporary: %s', async (status, reason, temporary) => {
    github.state.intercept = (request) =>
      request.includes('/pulls/') ? { status, body: { message: 'octo-org secret' } } : undefined;
    expect(await failure()).toMatchObject({ reason, temporary });
  });

  it.each([
    ['retry-after', 403, { 'retry-after': '90' }, 90_000],
    ['no header on a 429', 429, {}, 60_000],
  ])('waits as GitHub asks: %s', async (_name, status, headers, retryAfterMs) => {
    github.state.intercept = () => ({ status, headers });
    expect(await failure()).toMatchObject({
      reason: 'github_rate_limit',
      temporary: true,
      retryAfterMs,
    });
  });

  it('waits until the limit resets', async () => {
    const reset = String(Math.ceil(Date.now() / 1_000) + 600);
    const headers = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset };
    github.state.intercept = () => ({ status: 403, headers });
    const { retryAfterMs } = await failure();
    expect(retryAfterMs).toBeGreaterThan(599_000);
    expect(retryAfterMs).toBeLessThan(603_000);
  });

  it('recognises a secondary limit by its message', async () => {
    const body = { message: 'You have exceeded a secondary rate limit' };
    github.state.intercept = () => ({ status: 403, body });
    expect(await failure()).toMatchObject({ temporary: true, retryAfterMs: 60_000 });
  });

  it('gives up on a request that gets no answer', async () => {
    github.state.intercept = () => 'hang';
    expect(await failure()).toMatchObject({ reason: 'github_unreachable', temporary: true });
    expect(await failure(connect('http://127.0.0.1:1').getPullRequest(ref))).toMatchObject({
      reason: 'github_unreachable',
      temporary: true,
    });
  });

  it('rejects content it does not expect', async () => {
    github.state.intercept = (request) =>
      request.includes('/pulls/') ? { status: 200, body: { state: 'odd' } } : undefined;
    expect(await failure()).toMatchObject({ reason: 'github_unexpected_content' });
  });

  it('puts no token, key or content into errors', async () => {
    github.state.intercept = (request) =>
      request.includes('/pulls/') ? { status: 500, body: { message: 'octo-org code' } } : undefined;
    const text = inspect(await failure(), { depth: 10, showHidden: true });
    expect(text).not.toContain(FAKE_TOKEN);
    expect(text).not.toMatch(/PRIVATE KEY|octo-org|bearer/i);
  });
});
