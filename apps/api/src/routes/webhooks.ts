import type { InstallationEvent, PullRequestEvent } from '@reviewpilot/core';
import type { ApplyResult, CreateRunResult, Delivery } from '@reviewpilot/db';
import { parseWebhook, verifySignature } from '@reviewpilot/github';
import { describeError } from '@reviewpilot/runtime';
import type { FastifyInstance, FastifyRequest } from 'fastify';

// GitHub sends at most 25 MB, but this much is read before the signature can be checked,
// so anyone could make the API hold it in memory. Installation events are far smaller.
const MAX_BODY_BYTES = 5 * 1024 * 1024;

const ALREADY_DONE = new Set<string>(['duplicate', 'exists']);

export interface WebhookOptions {
  secret: string;
  applyInstallationEvent: (delivery: Delivery, event: InstallationEvent) => Promise<ApplyResult>;
  createReviewRun: (delivery: Delivery, event: PullRequestEvent) => Promise<CreateRunResult>;
}

export function registerWebhookRoutes(server: FastifyInstance, options: WebhookOptions): void {
  // register() keeps the raw body parser away from every other route.
  server.register((scope, _options, done) => {
    scope.removeAllContentTypeParsers();
    // The signature covers the exact bytes, so the body must not be parsed first.
    scope.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, parsed) => {
      parsed(null, body);
    });

    scope.post('/webhooks/github', { bodyLimit: MAX_BODY_BYTES }, async (request, reply) => {
      const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
      const deliveryId = header(request, 'x-github-delivery');
      const eventName = header(request, 'x-github-event');
      const log = request.log.child({ deliveryId, eventName });

      const signature = header(request, 'x-hub-signature-256');
      if (!verifySignature({ body, signature, secret: options.secret })) {
        log.warn('webhook rejected: bad signature');
        return reply.code(401).send({ error: 'invalid signature' });
      }
      if (!deliveryId || !eventName) {
        log.warn('webhook rejected: missing headers');
        return reply.code(400).send({ error: 'missing GitHub headers' });
      }

      const webhook = parseWebhook(eventName, body);
      if (webhook.status === 'ignored') return reply.code(204).send();
      if (webhook.status === 'invalid') {
        log.warn({ problems: webhook.problems }, 'webhook rejected: unexpected content');
        return reply.code(400).send({ error: 'unexpected content' });
      }

      try {
        const { event } = webhook;
        const delivery = { deliveryId, eventName };
        const result =
          event.type === 'pull_request.updated'
            ? (await options.createReviewRun(delivery, event)).status
            : await options.applyInstallationEvent(delivery, event);
        const details = { type: event.type, result };
        if (result === 'unknown_installation') log.warn(details, 'webhook not applied');
        else log.info(details, 'webhook processed');
        return await reply.code(ALREADY_DONE.has(result) ? 200 : 202).send({ result });
      } catch (error) {
        // GitHub does not retry by itself. docs/PLAN.md tracks automating redelivery.
        log.error({ error: describeError(error) }, 'webhook failed, nothing was saved');
        return reply.code(503).send({ error: 'temporarily unavailable' });
      }
    });
    done();
  });
}

function header(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === 'string' ? value : undefined;
}
