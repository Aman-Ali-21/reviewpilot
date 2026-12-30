import { defineConfig } from 'vitest/config';

// Needs Docker. Each file starts its own containers, so files run one at a time
// to keep memory use low.
export default defineConfig({
  test: {
    include: ['{apps,packages}/*/src/**/*.integration.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
