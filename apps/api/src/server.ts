import type { ApiEnv } from '@reviewpilot/config';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerHealthRoutes, type ReadinessCheck } from './routes/health.ts';
import { registerWebhookRoutes, type WebhookOptions } from './routes/webhooks.ts';

export interface ServerOptions {
  checks: Readonly<Record<string, ReadinessCheck>>;
  logLevel: ApiEnv['LOG_LEVEL'];
  /** Where logs go. Standard output unless a test wants to read them. */
  logStream?: { write(line: string): void };
  webhooks: WebhookOptions;
}

export function buildServer(options: ServerOptions): FastifyInstance {
  const stream = options.logStream ? { stream: options.logStream } : {};
  const server = Fastify({ logger: { level: options.logLevel, ...stream } });
  registerHealthRoutes(server, options.checks);
  registerWebhookRoutes(server, options.webhooks);
  return server;
}
