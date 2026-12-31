# Architecture

## Today (Phase 2)

```mermaid
flowchart LR
  GitHub -->|signed webhook| API[apps/api]
  Host[Browser or host] -->|/health, /ready| API
  API -->|installations, deliveries, runs| Postgres[(Postgres)]
  API -->|run ID| Redis[(Redis queue)]
  Redis --> Worker[apps/worker]
  Worker -->|run state| Postgres
  Worker -->|fixed test comment| GitHub
```

A pull request gets one fixed test comment. No model is involved yet, and this has only been tested
against a fake GitHub so far.

**Postgres is the source of truth, and the queue only says what to do next.** The API stores a run
before it queues it, and the worker queues any unfinished run that has no job. So a crash or a Redis
outage delays a run but does not lose it. The [Phase 2 plan](plans/phase-2.md) explains the design.

### A webhook, step by step

```mermaid
sequenceDiagram
  participant G as GitHub
  participant A as API
  participant P as Postgres
  G->>A: POST /webhooks/github
  A->>A: Check signature over the raw bytes
  A->>A: Validate the content
  A->>P: Begin, insert delivery ID
  alt ID already stored
    A-->>G: 200 duplicate
  else new
    A->>P: Apply the event, commit
    A-->>G: 202 applied
  end
```

[Decision record 2](adr/0002-webhook-processing.md) explains why.

## Target

```mermaid
flowchart LR
  GitHub -->|webhook| API[Webhook API]
  API -->|delivery record| Postgres[(Postgres)]
  API -->|job| Redis[(Redis queue)]
  Redis --> Worker[Review worker]
  Worker -->|review| GitHub
  Worker --> LLM[LLM provider]
  Worker --> Postgres
  Dashboard -->|authorised requests| API
```

This differs from the build guide's diagram in two places. The API writes a delivery record, which
is how a redelivered webhook is recognised. The dashboard goes through the API, so access checks
live in one place. Both are proposals from [the Phase 0 plan](plans/phase-0.md), to confirm before the phases that
build them.

## Dependency rule

Dependencies point inward. `packages/core` holds pure logic and may import only its own files;
ESLint enforces this with an allowlist. Everything that talks to the outside world sits in an app or
an adapter package and is passed in.

| Package            | May depend on                        |
| ------------------ | ------------------------------------ |
| `packages/core`    | Nothing                              |
| `packages/config`  | Zod                                  |
| `packages/db`      | `core`, Drizzle, the Postgres client |
| `packages/github`  | `core`, Zod; Octokit from Phase 2    |
| `packages/runtime` | The Redis client, BullMQ             |
| `apps/*`           | Any package                          |

ESLint enforces the `core` row. The others are conventions checked in review.

## How the apps behave

- **Startup:** environment settings are validated first. A bad one stops the app and names the
  variable, never its value.
- **Dependency outages:** both apps start and keep running while Postgres or Redis is down, and
  reconnect by themselves. `/ready` returns 503 and names the failed dependency.
- **Health:** `/health` ignores dependencies, so an outage elsewhere does not cause restarts.
- **Shutdown:** SIGTERM or SIGINT closes the server and connections, then the process exits. After
  10 seconds it is forced to exit with an error.
- **Logs:** JSON, with only the name, code and message of an error. Client libraries can attach
  passwords to error objects, so those are never logged whole.

## Run states

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running
  queued --> failed
  queued --> cancelled
  queued --> skipped
  running --> queued: retry
  running --> completed
  running --> failed
  running --> cancelled
  running --> skipped
```

The rules are in `packages/core/src/run-state.ts`. Each claim by a worker raises the run's attempt
number, so a worker that was replaced can no longer change it.
