import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'kimi-account',
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/setup.ts'],
  },
});
