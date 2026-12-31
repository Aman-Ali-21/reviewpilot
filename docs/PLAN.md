# ReviewPilot: Phase 1 plan

Status: **approved**. Tasks 1 to 5 are done; Task 6 is next.
Source of truth: the ReviewPilot build guide. Versions and GitHub docs checked 2026-12-30.
Previous phase: [Phase 0](plans/phase-0.md).

## 1. Goal

ReviewPilot can be installed as a GitHub App, and it safely receives GitHub's webhooks. The guide's
exit criterion is that the signature and duplicate tests pass.

It is done when:

1. A webhook with a missing or wrong signature is rejected and changes nothing.
2. The same delivery sent twice, even at the same moment, is processed once.
3. Installing the App on a repository stores the installation and its repositories.
4. Adding or removing repositories updates them. Uninstalling deletes them.
5. All of this works with a real GitHub App on Aman's account, not only in tests.
6. The response time of real deliveries is recorded and compared with the 2 second target.

Not in Phase 1: reacting to pull requests, calling the GitHub API, queue jobs, comments, LLM calls.

## 2. Needed from Aman

Nothing is needed to start. Tasks 1 to 5 use test data. Task 6 needs:

| #   | Item                                                                                           |
| --- | ---------------------------------------------------------------------------------------------- |
| A   | Nothing to install: smee.io forwards webhooks to this PC (Cloudflare's tunnel kept timing out) |
| B   | A GitHub App, registered with the settings below                                               |

**Settings for the App** (GitHub: Settings, Developer settings, GitHub Apps, New GitHub App):

| Field                     | Value                                                          |
| ------------------------- | -------------------------------------------------------------- |
| Name                      | Must be unique on GitHub, for example `reviewpilot-dev-aman`   |
| Homepage URL              | `https://github.com/Aman-Ali-21/reviewpilot`                   |
| Webhook URL               | The smee.io address (see the runbook)                          |
| Webhook secret            | The `GITHUB_WEBHOOK_SECRET` value from `.env`                  |
| Repository permissions    | Contents: read. Pull requests: read and write. Metadata: read. |
| Subscribe to events       | None yet. Installation events are always sent.                 |
| Where can it be installed | Only on this account                                           |

**Do not generate a private key yet.** Phase 1 never calls GitHub, so it is not needed until Phase 2.
Never paste the webhook secret into chat.

## 3. Decisions to approve

| Decision                | Choice                                                                                                 | Reason                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Signature check         | About ten lines using Node's `crypto`, not a library                                                   | It is easy to test and to explain. It uses HMAC-SHA256 over the raw body and `timingSafeEqual`, as GitHub's docs describe.                                     |
| Installation events     | Handled at once, in the same database transaction as the delivery record                               | If anything fails, both are undone, so a redelivery works. The work is a few small queries, so it needs no queue. Pull requests will use the queue in Phase 2. |
| Uninstall               | Deletes the installation and everything under it at once                                               | Simpler than the background job proposed earlier, and there is little data yet                                                                                 |
| Suspended installations | Stored as suspended, not deleted                                                                       | GitHub sends separate suspend and unsuspend events                                                                                                             |
| Repository identity     | Add GitHub's numeric repository ID to the `repositories` table                                         | The guide stores only the name, and names change                                                                                                               |
| Payload storage         | Never store or log webhook bodies                                                                      | They can contain private repository details                                                                                                                    |
| Body size limit         | 5 MB                                                                                                   | Fastify's default of 1 MB could reject a large installation. GitHub's maximum is 25 MB, but accepting that before checking a signature would waste memory.     |
| Webhook secret          | At least 32 characters, required by the API. `pnpm dev` generates a random one when it creates `.env`. | No shared default that could reach production                                                                                                                  |

New dependencies: `drizzle-orm` 0.45.4 and `drizzle-kit` 0.31.11, both from the guide's stack.
Octokit waits for Phase 2, when the first GitHub API call is made.

## 4. How a webhook is handled

| Step                                                              | If it fails            |
| ----------------------------------------------------------------- | ---------------------- |
| 1. Read the raw body, up to 5 MB                                  | 413                    |
| 2. Verify `X-Hub-Signature-256`                                   | 401, nothing stored    |
| 3. Ignore events ReviewPilot does not use                         | 204, nothing stored    |
| 4. Validate the body with Zod                                     | 400, nothing stored    |
| 5. In one transaction, store the delivery ID and apply the change | 503, everything undone |
| 6. A delivery ID seen before changes nothing                      | 200                    |
| 7. Success                                                        | 202                    |

Two GitHub behaviours shape this:

- **GitHub does not retry failed deliveries.** If the API is down, the event is lost until someone
  redelivers it, which is possible for 3 days. Phase 1 documents doing this by hand. Section 7
  covers automating it.
- **A redelivery keeps its original delivery ID.** This is why a failed delivery must leave no record
  behind, and why a processed one can be recognised.

## 5. Tables

| Table                | Columns                                                                                                           |
| -------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `installations`      | `id`, `github_installation_id` unique, `account`, `suspended_at`, `needs_sync`, `created_at`                      |
| `repositories`       | `id`, `installation_id` (deleted with its installation), `github_repository_id` unique, `full_name`, `created_at` |
| `webhook_deliveries` | `delivery_id` primary key, `event`, `received_at`                                                                 |

`needs_sync` means the stored repository list may be out of date. GitHub sends an empty removal list when
access changes from all repositories to selected ones, so the event alone cannot say what was removed.

The guide's `config` and `monthly_cap` columns are added in Phase 6, when something uses them.
Delivery records hold no account data, so they stay after an uninstall.

## 6. Tasks

One at a time. For each: restate, list files, write tests, implement, run checks, summarise. Each task
gets its own branch, and reaches `main` only after CI passes on it.

### Task 1: Schema and migrations

- **Files:** `packages/db/src/schema.ts`, `packages/db/migrations/`, a migrate script, `scripts/prepare-dev.ts`, `ci.yml`
- **Tests first:** migrations apply to an empty Postgres; running them again changes nothing; deleting
  an installation deletes its repositories; duplicate IDs are rejected.
- **Accept:** `pnpm dev` applies migrations. CI fails if the schema changes without a migration.

### Task 2: Webhook secret and signature check

- **Files:** `packages/config/src/env.ts`, `scripts/ensure-env-file.ts`, `packages/github/src/verify-signature.ts`, tests
- **Tests first:** GitHub's published example passes; a changed body, wrong secret, missing header,
  wrong prefix, wrong length and non-hex text all fail without throwing; Unicode bodies work.
- **Accept:** a new `.env` gets its own random secret, and an existing `.env` is never changed.

### Task 3: Payload validation

- **Files:** `packages/github/src/events.ts`, tests, `tests/fixtures/github/`
- **Tests first:** the seven supported actions parse into small internal types; missing fields are
  rejected; unknown extra fields are accepted, because GitHub adds fields over time.
- **Supported:** `installation` (created, deleted, suspend, unsuspend, new_permissions_accepted) and
  `installation_repositories` (added, removed). `new_permissions_accepted` needs no change.
- **Accept:** fixtures are made up, with no real account data.

### Task 4: Storing installations

- **Files:** `packages/db/src/installations.ts` and its integration test
- **Tests first, on real Postgres:** each action has the right effect; the same delivery sent twice at
  once is applied once; a failure halfway leaves no delivery record, and sending it again works.
- **Also tested:** an empty removal list sets `needs_sync` and deletes nothing.
- **Accept:** events for an unknown installation are logged and change nothing, so a late event cannot
  restore data after an uninstall.

### Task 5: `POST /webhooks/github`

- **Files:** `apps/api/src/routes/webhooks.ts`, tests, `apps/api/src/main.ts`
- **Tests first:** every row of the table in section 4; the signature is checked against the raw bytes;
  logs contain the delivery ID but never the body, signature or secret.
- **Accept:** an integration test sends signed webhooks to the real API process and checks the database.

### Task 6: Real GitHub App and docs

- **Files:** `docs/runbook.md`, `docs/ARCHITECTURE.md`, `docs/adr/0002-webhook-processing.md`, `README.md`
- **Steps:** start the forwarder, register the App, install it on one repository, add and remove a
  repository, redeliver one event from GitHub's page, then uninstall.
- **Accept:** the database is right after every step, and the response times are recorded.

Phase 1 then ends with an explanation of the decisions and three interview-style questions.

## 7. Risks and open questions

| #   | Issue                                                                                                                                                                                 | Proposed answer                                                                | Before                        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------- |
| 1   | Events can arrive out of order. A repository added before its installation is stored would be ignored.                                                                                | Accept for now; compare with GitHub's API once Phase 2 can call it             | Phase 2                       |
| 2   | Deliveries missed while the API is down are lost                                                                                                                                      | A scheduled job that asks GitHub for failed deliveries and requests them again | Phase 3, the first deployment |
| 3   | Saving a delivery and queueing its job are two steps, so a crash between them loses the job                                                                                           | Decide in the Phase 2 plan                                                     | Phase 2                       |
| 4   | `failed` is final, and only one run is allowed per commit and prompt version, so a failed review cannot be run again                                                                  | Decide in the Phase 2 plan                                                     | Phase 2                       |
| 5   | A new prompt version can review the same commit again, but F3 forbids duplicate comments                                                                                              | Allow the run, but skip any finding already posted on that pull request        | Phase 2                       |
| 6   | Delivery records grow forever                                                                                                                                                         | Delete those older than 30 days, well past GitHub's 3 day limit                | Phase 2                       |
| 7   | `findings` has no columns for the explanation or suggested fix, and a fix can contain source code                                                                                     | Store the explanation; post the fix without storing it                         | Phase 3                       |
| 8   | No LLM provider, spending cap or hosting provider is chosen                                                                                                                           | Aman chooses                                                                   | Phase 3                       |
| 9   | Spend limits arrive in Phase 6, but a paid key is live from Phase 3                                                                                                                   | Add a simple hard cap per run and per month                                    | Phase 3                       |
| 10  | The guide's diagram has the dashboard reading Postgres directly                                                                                                                       | The dashboard uses the API only                                                | Phase 7                       |
| 11  | Repositories marked `needs_sync` may stay stored after access is removed. ReviewPilot cannot read them, because GitHub's tokens stop covering them, but F1 says their data should go. | Fetch the current list from GitHub and delete the rest                         | Phase 2                       |
