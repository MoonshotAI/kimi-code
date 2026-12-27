import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  test: {
    name: `interaction-perf-${process.env['PERF_PROFILE'] ?? 'local'}`,
    include: ['*.perf.ts'],
    setupFiles: ['./setup.ts'],
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 15 * 60_000,
    hookTimeout: 60_000,
  },
});
