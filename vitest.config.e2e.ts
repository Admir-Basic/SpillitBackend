import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    setupFiles: ['dotenv/config'],
    include: ['**/*.e2e-spec.ts'],
    env: { LOG_LEVEL: 'warn' },
    // Suites share one database; run them one after another.
    fileParallelism: false,
  },
});
