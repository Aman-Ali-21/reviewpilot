# ReviewPilot: Phase 0 plan

Status: **complete**. All seven tasks are done, and CI has been seen passing on `main` and failing on a pull request with a failing test.
Source of truth: the ReviewPilot build guide. Versions checked 2026-12-29.

## 1. Goal

Phase 0 delivers the monorepo, Docker and CI. The exit criterion is a one-command start.

It is done when, on a clean clone with Docker running:

1. `pnpm install`, then `pnpm dev`, starts Postgres, Redis, the API and the worker.
2. `GET /health` returns 200 whenever the API process is up.
3. `GET /ready` returns 200 when Postgres and Redis both answer, and 503 naming the failed dependency when either does not.
4. `pnpm check` (lint, typecheck, unit tests, build) and `pnpm test:integration` pass locally.
5. The same checks pass in GitHub Actions.

Not in Phase 0: webhooks, GitHub App code, database tables, queue jobs, LLM calls, dashboard, deployment.

## 2. Needed from Aman

| #   | Item                                                           | Why                                                                                                  | Blocks       |
| --- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------ |
| A   | Install Docker Desktop                                         | No Docker was found on Windows or in the Ubuntu WSL distro. Compose and Testcontainers both need it. | Tasks 4 to 6 |
| B   | Create an empty GitHub repository and choose public or private | CI can only be proven on GitHub                                                                      | Task 7       |
| C   | Approve the decisions in section 3                             | They shape every later phase                                                                         | Task 1       |

Memory is a risk. This machine has 7.9 GB of RAM and had 1.5 GB free when checked. Close heavy apps before running containers. If it is still tight, cap WSL memory in `.wslconfig`; that cap would also apply to Ubuntu.

No GitHub App key or LLM key is needed in Phase 0.

## 3. Decisions to approve

| Decision            | Choice                                      | Reason                                                                                                                 |
| ------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Node.js             | 24 LTS; CI uses 24.24.0                     | 24.12.0 is already installed. 26 is also LTS, but moving gains nothing here.                                           |
| TypeScript          | **6.0.3, not the latest 7.1.2**             | `typescript-eslint` 8.77.0 supports TypeScript below 6.1.0 only. Revisit when it supports 7.                           |
| Monorepo tool       | pnpm workspaces, without Turborepo          | Few packages, so a build cache is not worth another dependency yet                                                     |
| Postgres            | 18.7, on host port **5433**                 | A local Postgres 18 service already uses 5432. 19.0 is a first major release.                                          |
| Redis               | 8.12.2, on host port 6379                   | Current stable; port is free                                                                                           |
| What runs in Docker | Postgres and Redis only                     | The API and worker run on Node directly: faster reloads and less memory. Their images come with deployment in Phase 3. |
| Keeping `core` pure | ESLint `no-restricted-imports`              | Built into ESLint, so no extra dependency                                                                              |
| Folders             | Create each package when it is first needed | Avoids empty packages. The final layout still matches the guide.                                                       |

## 4. Pinned dependencies

Exact versions, with the lockfile committed.

| Package                                           | Version | Used for                                                             |
| ------------------------------------------------- | ------- | -------------------------------------------------------------------- |
| pnpm                                              | 12.31.0 | Workspaces (12.18.0 is installed; `packageManager` sets the version) |
| typescript                                        | 6.0.3   | Strict type checking and build                                       |
| @types/node                                       | 24.19.5 | Node types                                                           |
| eslint                                            | 10.17.0 | Lint                                                                 |
| typescript-eslint                                 | 8.77.0  | Typed lint rules, including the ban on `any`                         |
| prettier                                          | 3.10.3  | Formatting                                                           |
| vitest                                            | 5.1.2   | Tests                                                                |
| @testcontainers/postgresql, @testcontainers/redis | 12.2.4  | Integration tests against real services                              |
| fastify                                           | 5.12.10 | API                                                                  |
| zod                                               | 4.6.7   | Environment validation                                               |
| pino                                              | 10.4.0  | Structured logs                                                      |
| pg, @types/pg                                     | 8.23.1  | Postgres connection                                                  |
| ioredis                                           | 6.2.0   | Redis connection; also a BullMQ peer dependency                      |

GitHub Actions: `checkout` v7.0.1, `setup-node` v7.2.0, `pnpm/action-setup` v6.1.1, each pinned to its commit SHA.

Added later, when first used: Drizzle and Octokit (Phase 1), BullMQ (Phase 2), Sentry (Phase 3), Next.js (Phase 7).

## 5. Tasks

One at a time. For each: restate, list files, write tests, implement, run checks, summarise.

### Task 1: Workspace and tooling

- **Files:** `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `eslint.config.js`, `.prettierrc`, `vitest.config.ts`, `.gitignore`, `.gitattributes`, `.nvmrc`, `AGENTS.md`
- **Accept:** `pnpm check` passes. A deliberate `any` fails lint and a deliberate type error fails typecheck; both are then removed.

### Task 2: `packages/config`

- **Files:** `packages/config/src/env.ts` and its test, `.env.example`
- **Tests first:** valid environment parses; a missing or malformed value fails, naming the variable but never printing its value.
- **Accept:** API and worker refuse to start with an invalid environment.

### Task 3: `packages/core` and its import boundary

- **Files:** `packages/core/src/run-state.ts` and its test, ESLint boundary rule
- **Tests first:** every pair of the six run states is checked as allowed or rejected.
- **Accept:** importing `pg`, `ioredis`, `fastify` or an adapter package from `core` fails lint.
- **Proposed transitions:** queued to running, cancelled, skipped or failed; running to completed, failed, cancelled, skipped or queued (retry). The other four states are final.

### Task 4: Docker Compose and `packages/db`

- **Files:** `docker-compose.yml`, `packages/db/src/client.ts` and its integration test
- **Tests first:** the connection check succeeds against a real Postgres, and fails within its timeout when Postgres is stopped.
- **Accept:** both containers report healthy, bind to 127.0.0.1 only and keep data across restarts.

### Task 5: `apps/api`

- **Files:** `apps/api/src/server.ts`, `routes/health.ts`, `main.ts`, tests
- **Tests first:** `/health` is 200; `/ready` is 200 with both services up, and 503 with either one down; responses contain no connection strings.
- **Accept:** shuts down cleanly on a stop signal.

### Task 6: `apps/worker` and the one-command start

- **Files:** `apps/worker/src/main.ts`, its test, root `dev` script
- **Behaviour:** the worker connects to Redis, logs that it is ready, and shuts down cleanly. It processes no jobs yet.
- **Accept:** `pnpm dev` meets items 1 to 3 of the goal from a clean clone.
- **Added while building:** `packages/runtime` holds the Redis connection, safe error logging and shutdown handling that both apps share. It is not in the guide's folder list.

### Task 7: CI and docs

- **Files:** `.github/workflows/ci.yml`, `README.md`, `docs/ARCHITECTURE.md`, `docs/adr/0001-monorepo-and-toolchain.md`
- **CI jobs, in parallel:** lint and typecheck, unit tests, integration tests, build. Read-only token permissions and no secrets.
- **Accept:** green on GitHub, and a pull request with a failing test turns red.

Phase 0 then ends with an explanation of the decisions and three interview-style questions for Aman.

## 6. Gaps and conflicts in the guide

Still-open items are tracked in [the current plan](../PLAN.md).

| #   | Issue                                                                                                                                                                 | Proposed answer                                                                 | Before  |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------- |
| 1   | The architecture diagram has no link from the webhook API to Postgres, but `webhook_deliveries` needs one                                                             | The API writes the delivery record, then queues the job                         | Phase 1 |
| 2   | F1 says uninstalling removes data, but not how soon or whether costs are kept                                                                                         | Delete all rows for that installation in a background job                       | Phase 1 |
| 3   | The run key includes prompt version, so a new prompt can review the same commit again. F3 forbids duplicate comments on the same commit.                              | Allow the new run, but skip any fingerprint already posted on that pull request | Phase 2 |
| 4   | F5 requires an explanation and suggested fix, but the `findings` table has no columns for them. A suggested fix can also contain source code, which must not be kept. | Store the explanation; post the suggested fix to GitHub without storing it      | Phase 3 |
| 5   | No LLM provider, spending cap or hosting provider is named, but Phase 3 must be deployed                                                                              | Aman chooses                                                                    | Phase 3 |
| 6   | Spend limits arrive in Phase 6, but the app is live with a paid key from Phase 3                                                                                      | Add a simple hard cap per run and per month in Phase 3                          | Phase 3 |
| 7   | The diagram has the dashboard reading Postgres directly, but section 7 defines an authorised API for the same data                                                    | The dashboard uses the API only, so access checks live in one place             | Phase 7 |
