import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: [
      {
        find: '@moonshot-ai/kimi-code-account/provider-credential',
        replacement: fileURLToPath(
          new URL('../account/src/provider-credential.ts', import.meta.url),
        ),
      },
      {
        find: '@moonshot-ai/kimi-code-account',
        replacement: fileURLToPath(new URL('../account/src/index.ts', import.meta.url)),
      },
    ],
  },
  test: {
    name: 'kimi-sdk',
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/setup.ts'],
    testTimeout: 15_000,
  },
});
