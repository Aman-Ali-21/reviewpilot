# ReviewPilot

A GitHub App that reviews pull requests and posts a few accurate, useful inline comments.
Precision beats volume: a noisy reviewer gets uninstalled.

> **Status: Phase 2, queue and test comment.** ReviewPilot can post a fixed test comment on a pull
> request. It does not review code yet.

## Run it locally

You need Node.js 24, pnpm and Docker.

```sh
pnpm install
pnpm dev
```

This creates `.env` if it is missing, starts Postgres and Redis in Docker, and runs the API and
worker with live reload. Then open <http://127.0.0.1:3001/ready>.

Press Ctrl+C to stop the apps. `pnpm services:down` stops Postgres and Redis and keeps their data.

## Commands

| Command                 | What it does                                      |
| ----------------------- | ------------------------------------------------- |
| `pnpm dev`              | Start everything for local development            |
| `pnpm check`            | Formatting, lint, typecheck, unit tests and build |
| `pnpm test:integration` | Tests against real Postgres and Redis containers  |
| `pnpm format`           | Fix formatting                                    |

## Layout

| Path               | Contents                                                        |
| ------------------ | --------------------------------------------------------------- |
| `apps/api`         | Fastify server: health checks and GitHub webhooks               |
| `apps/worker`      | Background worker; processes no jobs yet                        |
| `packages/core`    | Pure logic with no input or output, such as the run state rules |
| `packages/config`  | Environment validation                                          |
| `packages/db`      | Database tables, migrations and connection                      |
| `packages/github`  | Webhook signature check and validation                          |
| `packages/runtime` | Redis connection, safe error logging and shutdown for both apps |

## Troubleshooting

- **"Docker is not running":** start Docker Desktop, wait until it is ready, and run `pnpm dev` again.
- **A port is already in use:** the API uses 3001, Postgres 5433 and Redis 6379. The API port can be
  changed in `.env`; the other two are set in `docker-compose.yml` and must match `.env`.
- **"Invalid environment":** compare your `.env` with `.env.example`. If only
  `GITHUB_WEBHOOK_SECRET` is missing, add it with any random value of at least 32 characters.

## More

- [Architecture](docs/ARCHITECTURE.md)
- [Runbook](docs/runbook.md)
- [Current plan](docs/PLAN.md)
- [Decision records](docs/adr/)
