import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores(['**/dist/', '**/coverage/', '**/.next/']),
  {
    files: ['**/*.ts', '**/*.tsx'],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    // Core holds pure logic: no network, disk, database, GitHub or LLM access.
    // This is an allowlist, so a new library is rejected until someone allows it here.
    files: ['packages/core/src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?!\\.\\.?/(?!\\.\\./))',
              message: 'packages/core may only import its own files. Pass dependencies in instead.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: 'ImportExpression', message: 'packages/core may not use dynamic imports.' },
      ],
      'no-restricted-globals': ['error', 'fetch', 'process', 'console', 'globalThis'],
    },
  },
);
