import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { beforeAll, describe, expect, it } from 'vitest';

// Guards the project's coding rules: if someone relaxes the ESLint config, these fail.
const eslint = new ESLint({ cwd: fileURLToPath(new URL('../..', import.meta.url)) });

// Typed rules need the path of a real file in the TypeScript project.
const thisFile = fileURLToPath(import.meta.url);
const coreFile = fileURLToPath(new URL('../../packages/core/src/run-state.ts', import.meta.url));

async function ruleIdsFor(code: string, filePath = thisFile): Promise<(string | null)[]> {
  const results = await eslint.lintText(code, { filePath });
  return results.flatMap((result) => result.messages.map((message) => message.ruleId));
}

describe('lint rules', () => {
  // The first lint loads the whole TypeScript project, which is slow on a cold start.
  beforeAll(async () => {
    await ruleIdsFor('export {};\n');
  }, 60_000);

  it('accepts clean code', async () => {
    expect(await ruleIdsFor('export const answer = 42;\n')).toEqual([]);
  });

  it('rejects any', async () => {
    expect(await ruleIdsFor('export const value: any = 1;\n')).toContain(
      '@typescript-eslint/no-explicit-any',
    );
  });

  it('rejects promises that are not awaited', async () => {
    const code = 'async function run(): Promise<void> { await Promise.resolve(); }\nrun();\n';
    expect(await ruleIdsFor(code)).toContain('@typescript-eslint/no-floating-promises');
  });

  describe('packages/core stays pure', () => {
    it.each([
      'pg',
      'ioredis',
      'fastify',
      'octokit',
      'a-library-added-next-year',
      'node:fs',
      '@reviewpilot/config',
      '@reviewpilot/db',
      '../../db/src/client.ts',
    ])('rejects importing %s', async (name) => {
      expect(await ruleIdsFor(`import '${name}';\n`, coreFile)).toContain('no-restricted-imports');
    });

    it('rejects re-exports and dynamic imports', async () => {
      expect(await ruleIdsFor("export * from 'node:fs';\n", coreFile)).toContain(
        'no-restricted-imports',
      );
      expect(
        await ruleIdsFor("export const load = () => import('node:fs');\n", coreFile),
      ).toContain('no-restricted-syntax');
    });

    it.each(['fetch', 'process', 'console', 'globalThis'])(
      'rejects the global %s',
      async (name) => {
        expect(await ruleIdsFor(`export const io = ${name};\n`, coreFile)).toContain(
          'no-restricted-globals',
        );
      },
    );

    it("allows core's own files", async () => {
      expect(await ruleIdsFor("export * from './index.ts';\n", coreFile)).toEqual([]);
    });
  });
});
