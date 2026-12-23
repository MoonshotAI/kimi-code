import { defineConfig } from 'vitest/config';
import { desktopProjects } from './apps/desktop/vitest.projects';
import { kimiCodeProjects } from './apps/kimi-code/vitest.projects';
import { vscodeProjects } from './apps/vscode/vitest.projects';
import { TimedSequencer } from './scripts/vitest-shards.mjs';

export default defineConfig({
  test: {
    sequence: { sequencer: TimedSequencer },
    projects: [
      'packages/*/vitest.config.ts',
      'apps/desktop/packages/*/vitest.config.ts',
      ...kimiCodeProjects,
      'apps/vis/server',
      'apps/vis/web',
      ...desktopProjects,
      'tests/scenarios',
      ...vscodeProjects,
    ],
    coverage: {
      provider: 'v8',
      include: [
        'packages/*/src/**/*.{ts,vue}',
        'apps/*/src/**/*.{ts,vue}',
        'apps/desktop/packages/*/src/**/*.{ts,vue}',
        'apps/vis/*/src/**/*.{ts,tsx}',
      ],
      exclude: ['**/*.test.ts', '**/*.spec.ts', '**/dist/**'],
      reporter: ['text', 'html'],
    },
  },
});
