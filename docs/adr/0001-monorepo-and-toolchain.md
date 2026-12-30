# 1. Monorepo and toolchain

- Status: accepted
- Date: 2026-12-29

## Context

ReviewPilot has an API, a worker and later a dashboard, which share types and logic. One person
builds it on a laptop with 8 GB of memory, and every part must be explainable. The build guide sets
the main technologies; this record covers how they are put together.

## Decision

1. **pnpm workspaces, no build orchestrator.** Turborepo's cache is not worth a dependency for this
   few packages.
2. **Run TypeScript source directly in development.** Node 24 removes the types itself. Packages
   expose their source under the `development` condition and compiled files otherwise. Production
   uses compiled output.
3. **TypeScript 6.0.x, not 7.** `typescript-eslint` supports versions below 6.1.0 only, and its typed
   rules enforce the ban on `any`.
4. **Only Postgres and Redis run in Docker locally.** The apps run on Node, which saves memory and
   reloads faster.
5. **Integration tests use real services** through Testcontainers, not mocks.
6. **Dependencies are pinned exactly.** pnpm refuses very recent releases, and install scripts are
   denied unless allowed by name.

## Consequences

- Source must be erasable TypeScript: no enums or parameter properties. The compiler enforces it.
- Development and production load different files, so CI builds everything as well as testing it.
- Integration tests need Docker and take about a minute.
- Security fixes can be delayed by the release age rule. An urgent one needs an explicit exception.

## Revisit when

- `typescript-eslint` supports TypeScript 7.
- Builds or checks become slow enough for a cache to pay for itself.
