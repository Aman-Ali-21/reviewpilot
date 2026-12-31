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

// .env.example lists these without a value.
const optional = (schema: z.ZodType<string, string>) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

const workerSchema = sharedSchema
  .extend({
    GITHUB_APP_ID: optional(z.string().regex(/^\d+$/, 'expected a number')),
    GITHUB_PRIVATE_KEY_FILE: optional(z.string()),
    GITHUB_API_URL: z
      .url({
        // The token is sent to this address.
        protocol: /^https?$/,
        error: 'expected an https:// URL',
      })
      .refine(
        (url) => /^(https:|http:\/\/(127\.0\.0\.1|localhost)[:/])/.test(url),
        'expected an https:// URL',
      )
      .default('https://api.github.com'),
  })
  .superRefine((env, context) => {
    const names = ['GITHUB_APP_ID', 'GITHUB_PRIVATE_KEY_FILE'] as const;
    const missing = names.filter((name) => env[name] === undefined);
    // A new checkout has no GitHub App yet, and the rest should still run.
    if (env.NODE_ENV === 'development' && missing.length === names.length) return;
    for (const name of missing) {
      context.addIssue({ code: 'custom', path: [name], message: 'expected a value' });
    }
  });

export type WorkerEnv = z.infer<typeof workerSchema>;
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
  return parse(workerSchema, source);
}

export function loadMigrationEnv(source: EnvSource): Pick<WorkerEnv, 'DATABASE_URL'> {
  return parse(sharedSchema.pick({ DATABASE_URL: true }), source);
}
