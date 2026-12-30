import { z } from 'zod';

type EnvSource = Readonly<Record<string, string | undefined>>;

// Every rule has its own message. They are shown to operators and logged, so they
// must describe what is expected and never include the value that was received.
const PORT_MESSAGE = 'expected a whole number from 1 to 65535';

const port = z
  .string()
  .regex(/^\d{1,5}$/, PORT_MESSAGE)
  .transform(Number)
  .pipe(z.number().min(1, PORT_MESSAGE).max(65_535, PORT_MESSAGE));

const sharedSchema = z.object({
  // Defaults to production so that a forgotten setting never enables development behaviour.
  NODE_ENV: z
    .enum(['development', 'test', 'production'], 'expected development, test or production')
    .default('production'),
  LOG_LEVEL: z
    .enum(
      ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'],
      'expected fatal, error, warn, info, debug, trace or silent',
    )
    .default('info'),
  DATABASE_URL: z.url({
    protocol: /^postgres(ql)?$/,
    error: 'expected a postgresql:// URL',
  }),
  REDIS_URL: z.url({ protocol: /^rediss?$/, error: 'expected a redis:// or rediss:// URL' }),
});

const apiSchema = sharedSchema.extend({
  API_HOST: z.string().min(1, 'expected a host name or IP address').default('127.0.0.1'),
  API_PORT: port.default(3001),
  // No default, so a forgotten secret stops the API instead of weakening it.
  GITHUB_WEBHOOK_SECRET: z.string().min(32, 'expected at least 32 characters'),
});

export type WorkerEnv = z.infer<typeof sharedSchema>;
export type ApiEnv = z.infer<typeof apiSchema>;

/** Names each bad variable. Safe to log: it never contains a value. */
export class EnvError extends Error {
  override readonly name = 'EnvError';
}

function parse<T>(schema: z.ZodType<T>, source: EnvSource): T {
  const result = schema.safeParse(source);
  if (result.success) return result.data;

  const problems = result.error.issues.map((issue) => {
    const name = String(issue.path[0]);
    return source[name] === undefined
      ? `  ${name}: missing`
      : `  ${name}: invalid, ${issue.message}`;
  });
  // The Zod error is deliberately not attached as the cause, so no input can leak through it.
  throw new EnvError(`Invalid environment:\n${problems.join('\n')}`);
}

export function loadApiEnv(source: EnvSource): ApiEnv {
  return parse(apiSchema, source);
}

export function loadWorkerEnv(source: EnvSource): WorkerEnv {
  return parse(sharedSchema, source);
}
