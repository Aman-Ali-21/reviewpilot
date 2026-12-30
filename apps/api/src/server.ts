import type { ApiEnv } from '@reviewpilot/config';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerHealthRoutes, type ReadinessCheck } from './routes/health.ts';

export interface ServerOptions {
  checks: Readonly<Record<string, ReadinessCheck>>;
  logLevel: ApiEnv['LOG_LEVEL'];
}

export function buildServer(options: ServerOptions): FastifyInstance {
  const server = Fastify({ logger: { level: options.logLevel } });
  registerHealthRoutes(server, options.checks);
  return server;
}
