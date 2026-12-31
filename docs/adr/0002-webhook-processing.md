# 2. Webhook processing

- Status: accepted
- Date: 2026-12-30

## Context

GitHub sends webhooks to a public address, so anyone can send a fake one. It may send the same delivery
more than once, does not retry a failed one, and does not promise an order. A redelivery keeps its
original ID. GitHub gives up after 10 seconds; our target is under 2.

## Decision

1. **Check the signature first**, over the exact bytes received, using Node's `crypto`. Nothing is
   parsed or stored before that.
2. **Record the delivery ID and apply the event in one database transaction.** A unique key means that
   a delivery counts once, even when two copies arrive together. A failure undoes both, so the
   delivery can be sent again.
3. **Handle installation events during the request.** They need a few small queries. Reviews take
   minutes and will go through the queue.
4. **Ignore events for unknown installations and leave them unrecorded.** Creating the installation
   could bring back data after an uninstall, if events arrive late.
5. **Mark incomplete repository lists** with `needs_sync` instead of guessing. GitHub does not say what
   was removed when access changes from all repositories to selected ones.
6. **Never store or log webhook bodies.**

## Alternatives

- **A signature library.** It would replace about ten lines that are worth being able to explain.
- **Queue every event.** Saving the delivery and queueing the job are two steps, and a crash between
  them loses the event. Phase 2 has to solve this for reviews; installations avoid it.
- **Check for the delivery ID before inserting it.** Two copies arriving together would both pass.

## Consequences

- An event missed while the API is down stays missed until someone redelivers it. This must be
  automated before the first deployment.
- A repository list can be out of date until Phase 2 can ask GitHub for it.
