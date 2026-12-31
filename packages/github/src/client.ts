import { createAppAuth } from '@octokit/auth-app';
import { Octokit } from '@octokit/core';
import { ReviewError, type ChangedFile, type RepositoryRef } from '@reviewpilot/core';
import { z } from 'zod';
import { toReviewError } from './errors.ts';

const PAGE_SIZE = 100;

export interface PullRequestRef {
  githubInstallationId: number;
  githubRepositoryId: number;
  /** For example "octo-org/web". */
  repositoryName: string;
  prNumber: number;
}

export interface NewReview {
  headSha: string;
  summary: string;
  comments: { path: string; line: number; body: string }[];
}

/** Every method throws a ReviewError, which never contains a token or repository content. */
export interface GitHubClient {
  getPullRequest(ref: PullRequestRef): Promise<{ open: boolean; headSha: string }>;
  listChangedFiles(ref: PullRequestRef): Promise<ChangedFile[]>;
  /** The ID of a review by this App whose summary contains the text. */
  findOwnReview(ref: PullRequestRef, text: string): Promise<number | undefined>;
  /** Posts the summary and comments in one request, so either all of it appears or none. */
  postReview(ref: PullRequestRef, review: NewReview): Promise<number>;
  /** Every repository the installation can access. Throws if the list is not complete. */
  listRepositories(githubInstallationId: number): Promise<RepositoryRef[]>;
}

export interface GitHubClientOptions {
  appId: string;
  privateKey: string;
  apiUrl: string;
  /** Upper limit for each request. */
  timeoutMs: number;
}

const appSchema = z.object({ slug: z.string().min(1) });
const pullRequestSchema = z.object({
  state: z.enum(['open', 'closed']),
  head: z.object({ sha: z.string() }),
});
const filesSchema = z.array(z.object({ filename: z.string(), patch: z.string().optional() }));
const repositoriesSchema = z.object({
  total_count: z.int().nonnegative(),
  repositories: z.array(z.object({ id: z.int().positive(), full_name: z.string() })),
});
const reviewSchema = z.object({ id: z.int().positive() });
const reviewsSchema = z.array(
  // The user is null when the account was deleted.
  reviewSchema.extend({ body: z.string(), user: z.object({ login: z.string() }).nullable() }),
);

export function createGitHubClient(options: GitHubClientOptions): GitHubClient {
  const ignore = () => undefined;
  // By default Octokit writes warnings to the console, past the structured log.
  const log = { debug: ignore, info: ignore, warn: ignore, error: ignore };
  const octokit = new Octokit({
    baseUrl: options.apiUrl,
    userAgent: 'reviewpilot',
    log,
    request: {
      fetch: (url: string, init: RequestInit) =>
        fetch(url, { ...init, signal: AbortSignal.timeout(options.timeoutMs) }),
    },
  });
  // Keeps tokens in memory until shortly before they expire.
  const auth = createAppAuth({
    appId: options.appId,
    privateKey: options.privateKey,
    request: octokit.request,
    log,
  });

  async function send<T>(
    schema: z.ZodType<T>,
    getToken: () => Promise<{ token: string }>,
    route: string,
    parameters: Record<string, unknown> = {},
  ): Promise<T> {
    let data: unknown;
    try {
      const { token } = await getToken();
      const response = await octokit.request(route, {
        ...parameters,
        headers: { authorization: `bearer ${token}`, 'x-github-api-version': '2022-11-28' },
      });
      data = response.data;
    } catch (error) {
      throw toReviewError(error);
    }
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new ReviewError('github_unexpected_content', { temporary: false });
    return parsed.data;
  }

  const asApp = () => auth({ type: 'app' });
  // Narrower than what the App may do: one repository, and only what a review needs.
  const forRepository = (ref: PullRequestRef) => () =>
    auth({
      type: 'installation',
      installationId: ref.githubInstallationId,
      repositoryIds: [ref.githubRepositoryId],
      permissions: { contents: 'read', pull_requests: 'write' },
    });

  function pullRequestParameters(ref: PullRequestRef) {
    const [owner, repo] = ref.repositoryName.split('/');
    return { owner, repo, pull_number: ref.prNumber };
  }

  /** Yields one page at a time, so a caller can stop early. */
  async function* pages<T>(schema: z.ZodType<T[]>, ref: PullRequestRef, route: string) {
    for (let page = 1; ; page += 1) {
      const items = await send(schema, forRepository(ref), route, {
        ...pullRequestParameters(ref),
        per_page: PAGE_SIZE,
        page,
      });
      yield items;
      if (items.length < PAGE_SIZE) return;
    }
  }

  let botLogin: string | undefined;
  async function getBotLogin(): Promise<string> {
    botLogin ??= `${(await send(appSchema, asApp, 'GET /app')).slug}[bot]`;
    return botLogin;
  }

  return {
    async getPullRequest(ref) {
      const { state, head } = await send(
        pullRequestSchema,
        forRepository(ref),
        'GET /repos/{owner}/{repo}/pulls/{pull_number}',
        pullRequestParameters(ref),
      );
      return { open: state === 'open', headSha: head.sha };
    },

    async listChangedFiles(ref) {
      const files: ChangedFile[] = [];
      const route = 'GET /repos/{owner}/{repo}/pulls/{pull_number}/files';
      for await (const page of pages(filesSchema, ref, route)) {
        files.push(...page.map(({ filename, patch }) => ({ path: filename, patch })));
      }
      return files;
    },

    async findOwnReview(ref, text) {
      const login = await getBotLogin();
      const route = 'GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews';
      for await (const page of pages(reviewsSchema, ref, route)) {
        const own = page.find(({ user, body }) => user?.login === login && body.includes(text));
        if (own) return own.id;
      }
      return undefined;
    },

    async postReview(ref, { headSha, summary, comments }) {
      const { id } = await send(
        reviewSchema,
        forRepository(ref),
        'POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews',
        {
          ...pullRequestParameters(ref),
          commit_id: headSha,
          event: 'COMMENT',
          body: summary,
          // RIGHT is the new version of the file.
          comments: comments.map((comment) => ({ ...comment, side: 'RIGHT' })),
        },
      );
      return id;
    },

    async listRepositories(installationId) {
      const getToken = () =>
        auth({ type: 'installation', installationId, permissions: { metadata: 'read' } });
      const found = new Map<number, RepositoryRef>();
      for (let page = 1; ; page += 1) {
        const { total_count, repositories } = await send(
          repositoriesSchema,
          getToken,
          'GET /installation/repositories',
          { per_page: PAGE_SIZE, page },
        );
        for (const { id, full_name } of repositories) {
          found.set(id, { githubRepositoryId: id, fullName: full_name });
        }
        if (repositories.length === PAGE_SIZE) continue;
        // The list can shift between pages. Missing one would delete its data.
        if (found.size !== total_count) {
          throw new ReviewError('github_incomplete_list', { temporary: true });
        }
        return [...found.values()];
      }
    },
  };
}
