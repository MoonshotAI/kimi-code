import { defineConfig, type Plugin } from 'vitest/config';

import { rawTextPlugin } from '../../../build/raw-text-plugin.mjs';

export default defineConfig({
  root: import.meta.dirname,
  plugins: [rawTextPlugin() as Plugin],
  test: {
    name: 'scenarios-perf',
    include: ['*.perf.ts'],
    setupFiles: ['../support/setup.ts'],
    testTimeout: 30 * 60_000,
    hookTimeout: 30 * 60_000,
    fileParallelism: false,
    maxWorkers: 1,
  },
});
