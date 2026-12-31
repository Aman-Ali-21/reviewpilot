import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The format GitHub uses for the key files it generates. */
export function makePrivateKey(): string {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
}

/** Worker settings for a made-up GitHub App. Call remove() to delete the key file. */
export function fakeAppSettings(apiUrl: string) {
  const directory = mkdtempSync(join(tmpdir(), 'reviewpilot-key-'));
  const file = join(directory, 'key.pem');
  writeFileSync(file, makePrivateKey(), { mode: 0o600 });
  return {
    env: { GITHUB_APP_ID: '42', GITHUB_PRIVATE_KEY_FILE: file, GITHUB_API_URL: apiUrl },
    remove: () => {
      rmSync(directory, { recursive: true });
    },
  };
}

interface FakeReview {
  id: number;
  body: string;
  user: { login: string } | null;
  [field: string]: unknown;
}

interface Reply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export const FAKE_TOKEN = 'fake-installation-token';

/** A small GitHub API with one pull request. It checks authentication as GitHub does. */
export async function startFakeGitHub() {
  const state = {
    pullRequest: { state: 'open', head: { sha: 'a'.repeat(40) } },
    files: [] as { filename: string; patch?: string }[],
    reviews: [] as FakeReview[],
    repositories: [] as { id: number; full_name: string }[],
    /** Each request as "METHOD /path?query". */
    requests: [] as string[],
    tokenRequests: [] as unknown[],
    /** Return a reply to replace the normal one. Runs after a posted review is stored. */
    intercept: undefined as ((request: string) => Reply | 'hang' | undefined) | undefined,
  };

  function answer(method: string, url: URL, body: unknown): Reply {
    const page = <T>(items: T[]) => {
      const size = Number(url.searchParams.get('per_page') ?? 30);
      const start = (Number(url.searchParams.get('page') ?? 1) - 1) * size;
      return items.slice(start, start + size);
    };
    const pull = '/repos/octo-org/web/pulls/7';
    switch (`${method} ${url.pathname}`) {
      case 'GET /app':
        return { status: 200, body: { id: 1, slug: 'reviewpilot-example' } };
      case 'POST /app/installations/5001/access_tokens':
        state.tokenRequests.push(body);
        return {
          status: 201,
          body: {
            token: FAKE_TOKEN,
            expires_at: new Date(Date.now() + 3_600_000).toISOString(),
            permissions: {},
            repository_selection: 'selected',
          },
        };
      case `GET ${pull}`:
        return { status: 200, body: state.pullRequest };
      case `GET ${pull}/files`:
        return { status: 200, body: page(state.files) };
      case `GET ${pull}/reviews`:
        return { status: 200, body: page(state.reviews) };
      case `POST ${pull}/reviews`: {
        const review = {
          ...(body as { body: string }),
          id: state.reviews.length + 1,
          user: { login: 'reviewpilot-example[bot]' },
        };
        state.reviews.push(review);
        return { status: 200, body: review };
      }
      case 'GET /installation/repositories':
        return {
          status: 200,
          body: { total_count: state.repositories.length, repositories: page(state.repositories) },
        };
      default:
        return { status: 404, body: { message: 'Not Found' } };
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString();
    const method = request.method ?? '';
    const url = new URL(request.url ?? '', 'http://fake');
    const name = `${method} ${url.pathname}${url.search}`;
    state.requests.push(name);

    const token = (request.headers.authorization ?? '').replace(/^(bearer|token) /i, '');
    // An App proves who it is with a JWT, and uses an installation token for the rest.
    const allowed = url.pathname.startsWith('/app')
      ? token.split('.').length === 3
      : token === FAKE_TOKEN;
    let reply: Reply = { status: 401, body: { message: 'Bad credentials' } };
    if (allowed) reply = answer(method, url, text ? JSON.parse(text) : undefined);
    const replacement = state.intercept?.(name);
    if (replacement === 'hang') return;
    reply = replacement ?? reply;
    response.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers });
    response.end(JSON.stringify(reply.body ?? {}));
  }

  const server = createServer((request, response) => {
    handle(request, response).catch(() => response.destroy());
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Expected a TCP port');

  return {
    state,
    url: `http://127.0.0.1:${String(address.port)}`,
    async stop() {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
}
