import type { InstallationEvent, PullRequestEvent, RepositoryRef } from '@reviewpilot/core';
import { z } from 'zod';

export type ParsedWebhook =
  | { status: 'accepted'; event: InstallationEvent | PullRequestEvent }
  /** A valid kind of webhook that ReviewPilot has no use for. */
  | { status: 'ignored' }
  /** Names the bad fields. Safe to log: it never contains a value. */
  | { status: 'invalid'; problems: string[] };

// Objects accept unknown fields, because GitHub adds new ones over time.
const githubId = z.int().positive();

const repository = z
  .object({ id: githubId, full_name: z.string().min(1) })
  .transform(({ id, full_name }): RepositoryRef => ({
    githubRepositoryId: id,
    fullName: full_name,
  }));

// Enterprise accounts have a slug instead of a login.
const accountName = z.union([
  z.object({ login: z.string().min(1) }).transform(({ login }) => login),
  z.object({ slug: z.string().min(1) }).transform(({ slug }) => slug),
]);

const installationOnly = z.object({ installation: z.object({ id: githubId }) });

const created = z
  .object({
    installation: z.object({ id: githubId, account: accountName }),
    repositories: z.array(repository).optional(),
  })
  .transform(({ installation, repositories }): InstallationEvent => ({
    type: 'installation.created',
    githubInstallationId: installation.id,
    account: installation.account,
    repositories: repositories ?? [],
    listIncomplete: repositories === undefined,
  }));

const statusChange = (
  type: 'installation.deleted' | 'installation.suspended' | 'installation.unsuspended',
) =>
  installationOnly.transform(({ installation }): InstallationEvent => ({
    type,
    githubInstallationId: installation.id,
  }));

const repositoriesChanged = z
  .object({
    action: z.string(),
    installation: z.object({ id: githubId }),
    repositories_added: z.array(repository),
    // GitHub's schema does not promise an ID here.
    repositories_removed: z.array(z.object({ id: githubId.optional() })),
  })
  .transform((payload): InstallationEvent => {
    const removedIds = payload.repositories_removed.flatMap(({ id }) =>
      id === undefined ? [] : [id],
    );
    const someUnidentified = removedIds.length < payload.repositories_removed.length;
    // The list is empty when access changes from all repositories to selected ones.
    const unspecifiedRemoval =
      payload.action === 'removed' && payload.repositories_removed.length === 0;
    return {
      type: 'repositories.changed',
      githubInstallationId: payload.installation.id,
      added: payload.repositories_added,
      removedIds,
      listIncomplete: someUnidentified || unspecifiedRemoval,
    };
  });

const pullRequest = z
  .object({
    installation: z.object({ id: githubId }),
    repository,
    pull_request: z.object({
      number: z.int().positive(),
      draft: z.boolean(),
      head: z.object({ sha: z.string().regex(/^[0-9a-f]{40,64}$/) }),
    }),
  })
  .transform((payload): PullRequestEvent | undefined => {
    // GitHub sends another event when a draft becomes ready.
    if (payload.pull_request.draft) return undefined;
    return {
      type: 'pull_request.updated',
      githubInstallationId: payload.installation.id,
      githubRepositoryId: payload.repository.githubRepositoryId,
      repositoryName: payload.repository.fullName,
      prNumber: payload.pull_request.number,
      headSha: payload.pull_request.head.sha,
    };
  });

/** Gives undefined for a valid event that needs no work. */
type EventSchema = z.ZodType<InstallationEvent | PullRequestEvent | undefined>;

// Maps, because looking up "constructor" in a plain object would find something.
const schemas = new Map<string, Map<string, EventSchema>>([
  [
    'installation',
    new Map<string, EventSchema>([
      ['created', created],
      ['deleted', statusChange('installation.deleted')],
      ['suspend', statusChange('installation.suspended')],
      ['unsuspend', statusChange('installation.unsuspended')],
    ]),
  ],
  [
    'installation_repositories',
    new Map<string, EventSchema>([
      ['added', repositoriesChanged],
      ['removed', repositoriesChanged],
    ]),
  ],
  [
    'pull_request',
    new Map<string, EventSchema>([
      ['opened', pullRequest],
      ['synchronize', pullRequest],
      ['reopened', pullRequest],
      ['ready_for_review', pullRequest],
    ]),
  ],
]);

const withAction = z.object({ action: z.string() });

/**
 * Turns a webhook into ReviewPilot's own event type. Verify its signature first.
 * @param eventName The X-GitHub-Event header.
 */
export function parseWebhook(eventName: string, body: Buffer): ParsedWebhook {
  const actions = schemas.get(eventName);
  if (!actions) return { status: 'ignored' };

  let payload: unknown;
  try {
    payload = JSON.parse(body.toString('utf8'));
  } catch {
    return { status: 'invalid', problems: ['body is not valid JSON'] };
  }

  const action = withAction.safeParse(payload);
  if (!action.success) return invalid(action.error);
  const schema = actions.get(action.data.action);
  if (!schema) return { status: 'ignored' };

  const result = schema.safeParse(payload);
  if (!result.success) return invalid(result.error);
  return result.data ? { status: 'accepted', event: result.data } : { status: 'ignored' };
}

function invalid(error: z.ZodError): ParsedWebhook {
  const problems = error.issues.map((issue) => issue.path.join('.') || 'body is not an object');
  return { status: 'invalid', problems };
}
