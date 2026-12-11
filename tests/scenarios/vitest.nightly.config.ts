import { defineConfig } from 'vitest/config';

import { rawTextPlugin } from '../../build/raw-text-plugin.mjs';

export default defineConfig({
  root: import.meta.dirname,
  plugins: [rawTextPlugin()],
  test: {
    name: 'scenarios-nightly',
    include: ['nightly/**/*.test.ts'],
    setupFiles: ['./support/setup.ts'],
    testTimeout: 300_000,
    hookTimeout: 60_000,
  },
});
