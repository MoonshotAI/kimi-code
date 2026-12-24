import { resolve } from 'node:path';

import { defineConfig } from 'vitest/config';

const appRoot = resolve(import.meta.dirname, '../../..');

export default defineConfig({
  root: appRoot,
  resolve: { alias: [{ find: '@', replacement: resolve(appRoot, 'src') }] },
  test: {
    name: 'screen-diff',
    include: ['test/tui/screen-diff/screens.capture.ts'],
    setupFiles: [resolve(appRoot, 'test/setup.ts')],
    testTimeout: 600_000,
    hookTimeout: 600_000,
  },
});
