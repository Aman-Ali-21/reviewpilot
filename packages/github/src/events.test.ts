import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseWebhook } from './events.ts';

interface Payload {
  action?: unknown;
  installation: Record<string, unknown>;
  [field: string]: unknown;
}

function fixture(name: string): Payload {
  const url = new URL(`../../../tests/fixtures/github/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as Payload;
}

const parse = (event: string, payload: unknown) =>
  parseWebhook(event, Buffer.from(JSON.stringify(payload)));

const web = { githubRepositoryId: 9001, fullName: 'octo-org/web' };
const api = { githubRepositoryId: 9002, fullName: 'octo-org/api' };
const docs = { githubRepositoryId: 9003, fullName: 'octo-org/docs' };

describe('parseWebhook: supported events', () => {
  it.each([
    [
      'installation',
      'created',
      {
        type: 'installation.created',
        githubInstallationId: 5001,
        account: 'octo-org',
        repositories: [web, api],
        listIncomplete: false,
      },
    ],
    ['installation', 'deleted', { type: 'installation.deleted', githubInstallationId: 5001 }],
    ['installation', 'suspend', { type: 'installation.suspended', githubInstallationId: 5001 }],
    ['installation', 'unsuspend', { type: 'installation.unsuspended', githubInstallationId: 5001 }],
    [
      'installation_repositories',
      'added',
      {
        type: 'repositories.changed',
        githubInstallationId: 5001,
        added: [docs],
        removedIds: [],
        listIncomplete: false,
      },
    ],
    [
      'installation_repositories',
      'removed',
      {
        type: 'repositories.changed',
        githubInstallationId: 5001,
        added: [],
        removedIds: [9001],
        listIncomplete: false,
      },
    ],
  ])('%s %s', (event, action, expected) => {
    expect(parse(event, fixture(`${event}.${action}`))).toEqual({
      status: 'accepted',
      event: expected,
    });
  });

  it('accepts fields GitHub may add later', () => {
    const payload = fixture('installation.deleted');
    payload.installation['new_field'] = { anything: true };
    expect(parse('installation', { ...payload, another: 1 }).status).toBe('accepted');
  });
});

describe('parseWebhook: incomplete information', () => {
  it('marks a new installation whose repository list is missing', () => {
    const payload = fixture('installation.created');
    delete payload['repositories'];
    expect(parse('installation', payload)).toMatchObject({
      event: { repositories: [], listIncomplete: true },
    });
  });

  // GitHub sends this when access changes from all repositories to selected ones.
  it('marks a removal that does not say what was removed', () => {
    const payload = fixture('installation_repositories.removed');
    payload['repositories_removed'] = [];
    expect(parse('installation_repositories', payload)).toMatchObject({
      event: { removedIds: [], listIncomplete: true },
    });
  });

  it('applies the removals it can identify and marks the rest', () => {
    const payload = fixture('installation_repositories.added');
    payload['repositories_removed'] = [{ id: 9001 }, { full_name: 'octo-org/api' }];
    expect(parse('installation_repositories', payload)).toMatchObject({
      event: { added: [docs], removedIds: [9001], listIncomplete: true },
    });
  });

  it('uses the slug of an enterprise account, which has no login', () => {
    const payload = fixture('installation.created');
    payload.installation['account'] = { id: 1, slug: 'octo-enterprise', name: 'Octo' };
    expect(parse('installation', payload)).toMatchObject({ event: { account: 'octo-enterprise' } });
  });
});

describe('parseWebhook: ignored', () => {
  it('ignores events it does not use, without reading the body', () => {
    expect(parseWebhook('ping', Buffer.from('not json'))).toEqual({ status: 'ignored' });
    expect(parse('push', { ref: 'refs/heads/main' })).toEqual({ status: 'ignored' });
  });

  it('ignores accepted permissions and actions GitHub may add later', () => {
    const accepted = fixture('installation.new_permissions_accepted');
    expect(parse('installation', accepted)).toEqual({ status: 'ignored' });
    expect(parse('installation', { action: 'renamed' })).toEqual({ status: 'ignored' });
  });

  it.each(['constructor', '__proto__', 'toString'])('is not confused by the event %s', (event) => {
    expect(parse(event, {})).toEqual({ status: 'ignored' });
  });
});

describe('parseWebhook: invalid', () => {
  it.each(['', 'not json', '{"action":'])('rejects a body that is not JSON: "%s"', (body) => {
    expect(parseWebhook('installation', Buffer.from(body))).toEqual({
      status: 'invalid',
      problems: ['body is not valid JSON'],
    });
  });

  it.each([[null], [[]], ['text'], [{}], [{ action: 5 }]])('rejects %j', (payload) => {
    expect(parse('installation', payload).status).toBe('invalid');
  });

  it.each(['created', 'deleted', 'suspend', 'unsuspend'])('requires an ID for %s', (action) => {
    const payload = fixture(`installation.${action}`);
    delete payload.installation['id'];
    expect(parse('installation', payload)).toEqual({
      status: 'invalid',
      problems: ['installation.id'],
    });
  });

  it.each([0, -1, 1.5, '5001', 2 ** 53])('rejects the installation ID %j', (id) => {
    const payload = fixture('installation.deleted');
    payload.installation['id'] = id;
    expect(parse('installation', payload).status).toBe('invalid');
  });

  it('names the bad fields but never their values', () => {
    const payload = fixture('installation_repositories.added');
    payload['repositories_added'] = [{ id: 'private-value', full_name: '' }];
    const result = parse('installation_repositories', payload);
    expect(result).toEqual({
      status: 'invalid',
      problems: ['repositories_added.0.id', 'repositories_added.0.full_name'],
    });
  });
});

describe('parseWebhook: pull requests', () => {
  const opened = fixture('pull_request.opened') as Payload & {
    pull_request: Record<string, unknown>;
  };
  const withPullRequest = (change: Record<string, unknown>) =>
    parse('pull_request', { ...opened, pull_request: { ...opened.pull_request, ...change } });

  it.each(['opened', 'synchronize', 'reopened', 'ready_for_review'])('accepts %s', (action) => {
    expect(parse('pull_request', { ...opened, action })).toEqual({
      status: 'accepted',
      event: {
        type: 'pull_request.updated',
        githubInstallationId: 5001,
        githubRepositoryId: 9001,
        repositoryName: 'octo-org/web',
        prNumber: 7,
        headSha: 'a'.repeat(40),
      },
    });
  });

  it.each(['closed', 'edited', 'labeled', 'converted_to_draft'])('ignores %s', (action) => {
    expect(parse('pull_request', { ...opened, action })).toEqual({ status: 'ignored' });
  });

  it('ignores drafts', () => {
    expect(withPullRequest({ draft: true })).toEqual({ status: 'ignored' });
  });

  it('rejects a commit that is not a SHA, without repeating it', () => {
    expect(withPullRequest({ head: { sha: '../secret' } })).toEqual({
      status: 'invalid',
      problems: ['pull_request.head.sha'],
    });
  });
});
