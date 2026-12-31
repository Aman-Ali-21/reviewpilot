# ReviewPilot: Phase 2 plan

Status: **approved**. Tasks 1 to 6 are done. Task 7 waits for the real GitHub App.
Source of truth: the ReviewPilot build guide. Versions, GitHub docs and BullMQ docs checked 2026-12-31.
Tasks 1 to 6 do not need the real GitHub App. Task 7 does, and so does [Task 6 of Phase 1](../PLAN.md),
which is still open.

## 1. Goal

Opening a pull request makes ReviewPilot post one fixed test comment on the right line, through a
queue. The guide's exit criterion is: correct line, no duplicates. No model is involved yet.

It is done when:

1. Opening a pull request, or pushing to it, creates a run, and the worker posts one review with a
   summary and one inline comment on the first added line.
2. A redelivered webhook, a retried job, or a worker killed at any moment never posts twice.
3. A new commit cancels the older runs of that pull request.
4. A run whose job is lost, for example because Redis was down, still happens.
5. Every run ends in a final state, with a reason if it did not complete.
6. All of this works on a real pull request, not only against a fake GitHub.

Not in Phase 2: LLM calls, reading whole files, the `findings` table, repository config, spend limits.

## 2. Needed from Aman

| #   | Item                                                                            | Before |
| --- | ------------------------------------------------------------------------------- | ------ |
| A   | Approve this plan                                                               | Task 1 |
| B   | A private key for the App, saved outside the repository folder                  | Task 7 |
| C   | The App subscribed to the **Pull request** event                                | Task 7 |
| D   | Permission for the App to comment on a pull request in a public test repository | Task 7 |

Tasks 1 to 6 use a fake GitHub, so they need nothing after approval.

## 3. Decisions to approve

| Decision              | Choice                                                                                                                                                                 | Reason                                                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Saving, then queueing | Store the run as `queued` in the webhook's transaction, then add the job. The worker looks for queued runs without a job every minute.                                 | Postgres and Redis cannot share a transaction. A crash between the two only delays the run. Answers open question 3.        |
| Job contents          | Only the run ID, with job ID `run-<id>`                                                                                                                                | BullMQ ignores a second job with the same ID. Everything else is read from Postgres, so the queue holds no private data.    |
| Source of truth       | Postgres holds the state; finished and failed jobs are removed from Redis                                                                                              | A kept failed job would block its ID from being added again                                                                 |
| Posting once          | One review request containing the summary and the comment, with a hidden marker naming the commit. Before posting, look for that marker in reviews written by the App. | GitHub's API has no idempotency key. If the worker dies after GitHub accepts the review, the next attempt finds the marker. |
| Running again         | The unique key on repository, pull request, commit and prompt version ignores failed and cancelled runs                                                                | A failed run stays final, but the same commit can get a new run. Answers open question 4.                                   |
| Triggers              | `opened`, `synchronize`, `reopened`, `ready_for_review`. Drafts are ignored.                                                                                           | A draft is not ready for comments                                                                                           |
| Retries               | Up to 5 attempts with exponential backoff and jitter, counted in Postgres. A rate limit waits as long as GitHub asks.                                                  | Temporary errors heal; a wrong permission or a deleted pull request fails at once                                           |
| Private key           | The worker reads it from the file named in `GITHUB_PRIVATE_KEY_FILE`. The API never gets it.                                                                           | Less exposure than a value in `.env`. Reviewed when a host is chosen in Phase 3.                                            |
| Tokens                | One repository, contents read and pull requests write                                                                                                                  | GitHub allows narrowing a token below what the App has. They expire after an hour.                                          |
| GitHub client         | `@octokit/core` and `@octokit/auth-app`, without the retry and throttling plugins                                                                                      | BullMQ already retries. Two layers of retries would multiply each other.                                                    |

New dependencies, all from the guide's stack:

| Package                  | Version | Used by            |
| ------------------------ | ------- | ------------------ |
| `bullmq`                 | 6.9.8   | `packages/runtime` |
| `@octokit/core`          | 7.0.8   | `packages/github`  |
| `@octokit/auth-app`      | 8.3.1   | `packages/github`  |
| `@octokit/request-error` | 7.1.2   | `packages/github`  |

BullMQ released 6.9.11 yesterday. This project only accepts versions older than one day, so the version
is checked again when Task 3 starts.

## 4. How a pull request is handled

**In the API**, in one transaction: store the delivery, ignore unknown or suspended installations,
cancel older unfinished runs of the pull request, and store the new run. Then add the job. If Redis is
down the API still answers 202, because the run is saved.

**In the worker:**

| Step                                                             | Otherwise                                       |
| ---------------------------------------------------------------- | ----------------------------------------------- |
| 1. Move the run from `queued` to `running`, counting the attempt | Stop: it was cancelled or is already final      |
| 2. Fetch the pull request; its latest commit must be the run's   | `cancelled`: a newer commit has its own run     |
| 3. The pull request is open                                      | `cancelled`, so reopening it creates a new run  |
| 4. Fetch the changed files and find the first added line         | `skipped`: only deletions, binary or huge files |
| 5. Look for this commit's marker in the App's own reviews        | `completed`: it was already posted              |
| 6. Check that the run was not cancelled meanwhile                | Stop                                            |
| 7. Post the review for that exact commit                         | Retry, or `failed` after the last attempt       |
| 8. Store the review ID and move to `completed`                   | Retry; step 5 then finds the review             |

A commit pushed between steps 6 and 7 can still get a comment on the previous commit. GitHub then shows
that comment as outdated. It is not a duplicate, and this window cannot be closed completely.

**Finding the line.** GitHub's file list includes a `patch` in unified diff format. A pure function in
`packages/core` turns it into the lines that can be commented on. The request uses `line` with
`side: RIGHT`, which is the line number in the new file, and not `position`, which counts from the start
of the diff.

## 5. Table

`review_runs`:

| Column                                    | Notes                                                        |
| ----------------------------------------- | ------------------------------------------------------------ |
| `id`                                      |                                                              |
| `repository_id`                           | Deleted with its repository                                  |
| `pr_number`, `head_sha`, `prompt_version` | Unique with the repository, except failed and cancelled runs |
| `status`                                  | The six states from `packages/core`                          |
| `reason`                                  | A short fixed code, never GitHub's error text                |
| `attempts`                                | Limits retries even when a job is lost and added again       |
| `github_review_id`                        | Empty until posted                                           |
| `created_at`, `started_at`, `finished_at` | `finished_at` minus `started_at` gives the duration          |

The guide's `cost` column arrives in Phase 3 with the first model call.

## 6. Tasks

One at a time, as in Phase 1. Each reaches `main` only after CI passes on its branch.

### Task 1: Diff lines

- **Files:** `packages/core/src/diff.ts` and its test
- **Tests first:** several hunks; added, removed and unchanged lines; new, deleted and renamed files; a
  missing patch; "No newline at end of file"; hunk headers without a count; added text that itself
  looks like a diff header.
- **Accept:** every returned line exists on the new side of the diff.

### Task 2: Storing runs

- **Files:** `packages/db/src/schema.ts`, a migration, `packages/db/src/review-runs.ts`,
  `packages/github/src/events.ts`, `apps/api/src/routes/webhooks.ts`
- **Tests first, on real Postgres:** the same delivery and the same commit create one run; a new commit
  cancels older ones; a failed run allows another; only valid state changes happen, even when two
  workers try at once; uninstalling deletes runs.
- **Accept:** an unknown or suspended installation creates nothing.

### Task 3: The queue

- **Files:** `packages/runtime/src/queue.ts`, `apps/api/src/main.ts`, `apps/worker/src/main.ts`
- **Tests first, on real Redis:** a job is processed once; adding it twice changes nothing; with Redis
  down the webhook answers 202 within 2 seconds and the run happens after Redis returns; a run stuck in
  `running` after a crash is picked up again.
- **Accept:** SIGTERM lets the current job finish, or leaves it safe to repeat.

### Task 4: The GitHub client

- **Files:** `packages/github/src/client.ts`, `packages/github/src/private-key.ts`,
  `tests/helpers/fake-github.ts`
- **Tests first, against a fake GitHub over HTTP:** token scope, pagination, timeouts, primary and
  secondary rate limits, and which errors are temporary. Responses are validated with Zod.
- **Accept:** no token, key or source code appears in logs or errors.

### Task 5: Posting the comment

- **Files:** `apps/worker/src/review.ts`, `apps/worker/src/main.ts`, `packages/config/src/env.ts`
- **Tests first:** every row of the worker table in section 4; a marker written by another user is
  ignored; the worker is killed right after GitHub accepts the review, and no second review appears.
- **Accept:** a test goes from a signed webhook to a review on the fake GitHub, using the real API and
  worker processes.

### Task 6: Catching up with GitHub

- **Files:** `apps/worker/src/maintenance.ts`, `packages/db/src/installations.ts`
- **Tests first:** an installation marked `needs_sync` gets GitHub's current list, and repositories that
  are gone are deleted; if fetching any page fails, nothing is deleted; delivery records older than 30
  days are removed.
- **Accept:** open questions 1, 6 and 11 of the Phase 1 plan are closed.

### Task 7: Real pull request and docs

- **Steps:** on a public test repository: open a pull request, redeliver the webhook, push a commit, and
  stop the worker halfway through a run.
- **Files:** `docs/runbook.md`, `docs/ARCHITECTURE.md`, `docs/adr/0003-queue-and-posting-once.md`
- **Accept:** the comment is on the right line, there is one per commit, and the time from webhook to
  comment is recorded.

Phase 2 then ends with an explanation of the decisions and three interview-style questions.

## 7. Risks and open questions

| #   | Issue                                                                                         | Proposed answer                                                                                                                | Before  |
| --- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------- |
| 1   | GitHub's docs name `line` and `side` for review comments but do not describe them there       | They are described for single comments. Confirm on the real pull request.                                                      | Task 7  |
| 2   | A repository whose installation event was missed is unknown, so its pull requests are ignored | Log it. The runbook says to reinstall. Automated redelivery comes in Phase 3.                                                  | Phase 3 |
| 3   | Pushing many commits quickly posts a review for each one that finishes                        | Wait a short time before starting a run, once reviews cost money                                                               | Phase 3 |
| 4   | A new prompt version could repeat comments on the same commit                                 | Fingerprints, when real findings exist                                                                                         | Phase 3 |
| 5   | GitHub lists at most 3,000 files for a pull request                                           | Irrelevant for a test comment; size limits come with real reviews                                                              | Phase 3 |
| 6   | An uninstall whose webhook was missed leaves data behind, and its sync fails every minute     | Fixed by automated redelivery. Not deleted on a 404, because a wrong App ID gives the same answer and would delete everything. | Phase 3 |
