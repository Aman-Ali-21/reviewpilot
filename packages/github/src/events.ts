import { z } from 'zod';

export interface RepositoryRef {
  githubRepositoryId: number;
  fullName: string;
}

/** The parts of a webhook ReviewPilot uses, in its own terms. */
export type WebhookEvent =
  | {
      type: 'installation.created';
      githubInstallationId: number;
      account: string;
      repositories: RepositoryRef[];
      /** GitHub did not give the full picture, so the list must be fetched from its API. */
      listIncomplete: boolean;
    }
  | {
      type: 'installation.deleted' | 'installation.suspended' | 'installation.unsuspended';
      githubInstallationId: number;
    }
  | {
      type: 'repositories.changed';
      githubInstallationId: number;
      added: RepositoryRef[];
      removedIds: number[];
      /** As above: something was removed, but GitHub did not say what. */
      listIncomplete: boolean;
    };

export type ParsedWebhook =
  | { status: 'accepted'; event: WebhookEvent }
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
  .transform(({ installation, repositories }): WebhookEvent => ({
    type: 'installation.created',
    githubInstallationId: installation.id,
    account: installation.account,
    repositories: repositories ?? [],
    listIncomplete: repositories === undefined,
  }));

const statusChange = (
  type: 'installation.deleted' | 'installation.suspended' | 'installation.unsuspended',
) =>
  installationOnly.transform(({ installation }): WebhookEvent => ({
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
  .transform((payload): WebhookEvent => {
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

// Maps, because looking up "constructor" in a plain object would find something.
const schemas = new Map<string, Map<string, z.ZodType<WebhookEvent>>>([
  [
    'installation',
    new Map<string, z.ZodType<WebhookEvent>>([
      ['created', created],
      ['deleted', statusChange('installation.deleted')],
      ['suspend', statusChange('installation.suspended')],
      ['unsuspend', statusChange('installation.unsuspended')],
    ]),
  ],
  [
    'installation_repositories',
    new Map<string, z.ZodType<WebhookEvent>>([
      ['added', repositoriesChanged],
      ['removed', repositoriesChanged],
    ]),
  ],
]);

const withAction = z.object({ action: z.string() });

/**
 * Turns a webhook into a {@link WebhookEvent}. Verify its signature first.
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
  return result.success ? { status: 'accepted', event: result.data } : invalid(result.error);
}

function invalid(error: z.ZodError): ParsedWebhook {
  const problems = error.issues.map((issue) => issue.path.join('.') || 'body is not an object');
  return { status: 'invalid', problems };
}
