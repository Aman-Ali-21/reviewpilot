import { describe, expect, it } from 'vitest';
import { EnvError, loadApiEnv, loadWorkerEnv } from './env.ts';

const valid = {
  NODE_ENV: 'production',
  LOG_LEVEL: 'warn',
  DATABASE_URL: 'postgresql://user:pass@db.internal:5432/app',
  REDIS_URL: 'rediss://default:pass@cache.internal:6379',
  API_HOST: '0.0.0.0',
  API_PORT: '8080',
  GITHUB_WEBHOOK_SECRET: 'x'.repeat(32),
};

function errorFrom(run: () => unknown): EnvError {
  try {
    run();
  } catch (error) {
    if (error instanceof EnvError) return error;
    throw error;
  }
  throw new Error('Expected an EnvError');
}

describe('loadApiEnv', () => {
  it('parses a valid environment and converts the port to a number', () => {
    expect(loadApiEnv(valid)).toEqual({ ...valid, API_PORT: 8080 });
  });

  it('drops variables it does not know about', () => {
    expect(loadApiEnv({ ...valid, UNRELATED: 'x' })).not.toHaveProperty('UNRELATED');
  });

  it('applies defaults only to settings that are safe to default', () => {
    const { DATABASE_URL, REDIS_URL, GITHUB_WEBHOOK_SECRET } = valid;
    expect(loadApiEnv({ DATABASE_URL, REDIS_URL, GITHUB_WEBHOOK_SECRET })).toEqual({
      NODE_ENV: 'production',
      LOG_LEVEL: 'info',
      DATABASE_URL,
      REDIS_URL,
      API_HOST: '127.0.0.1',
      API_PORT: 3001,
      GITHUB_WEBHOOK_SECRET,
    });
  });

  it('reports every problem at once', () => {
    const error = errorFrom(() => loadApiEnv({ API_PORT: 'abc' }));
    expect(error.message).toContain('DATABASE_URL: missing');
    expect(error.message).toContain('REDIS_URL: missing');
    expect(error.message).toContain('API_PORT: invalid');
    expect(error.message).toContain('GITHUB_WEBHOOK_SECRET: missing');
  });

  it.each([
    ['NODE_ENV', 'secret-staging'],
    ['LOG_LEVEL', 'secret-loud'],
    ['DATABASE_URL', 'mysql://user:secret-pass@host/db'],
    ['DATABASE_URL', 'secret-not-a-url'],
    ['REDIS_URL', 'http://:secret-pass@host'],
    ['API_PORT', 'secret-port'],
    ['GITHUB_WEBHOOK_SECRET', 'secret-31-characters-long------'],
    ['GITHUB_WEBHOOK_SECRET', ''],
  ])('rejects a malformed %s without revealing its value (%s)', (name, value) => {
    const error = errorFrom(() => loadApiEnv({ ...valid, [name]: value }));
    expect(error.message).toContain(`${name}: invalid`);
    expect(`${error.message} ${error.stack ?? ''} ${JSON.stringify(error)}`).not.toContain(
      'secret',
    );
    expect(error.cause).toBeUndefined();
  });

  it.each(['0', '65536', '-1', '80.5', '1e3', '0x50', ' ', ''])('rejects port "%s"', (port) => {
    const error = errorFrom(() => loadApiEnv({ ...valid, API_PORT: port }));
    expect(error.message).toContain('API_PORT: invalid');
  });

  it.each(['1', '65535'])('accepts port "%s"', (port) => {
    expect(loadApiEnv({ ...valid, API_PORT: port }).API_PORT).toBe(Number(port));
  });
});

describe('loadWorkerEnv', () => {
  it('ignores API settings, even invalid ones', () => {
    const env = loadWorkerEnv({ ...valid, API_PORT: 'abc', GITHUB_WEBHOOK_SECRET: '' });
    expect(env).not.toHaveProperty('API_PORT');
    expect(env).not.toHaveProperty('GITHUB_WEBHOOK_SECRET');
    expect(env.REDIS_URL).toBe(valid.REDIS_URL);
  });

  it('requires the connection settings', () => {
    const error = errorFrom(() => loadWorkerEnv({}));
    expect(error.message).toContain('DATABASE_URL: missing');
    expect(error.message).toContain('REDIS_URL: missing');
  });
});
