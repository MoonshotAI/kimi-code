import { resolve } from 'node:path';

import { defineConfig } from 'vitest/config';

import { kimiCodeProjects } from '../../apps/kimi-code/vitest.projects';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'fixture-contracts', include: ['scripts/test-infra/fixtures.spec.ts', 'scripts/test-infra/windows-cleanup.spec.ts'], setupFiles: ['packages/testkit/test/setup.ts'] } },
      ...kimiCodeProjects.map(project => ({
        ...project,
        test: {
          ...project.test,
          include: [
            'test/tui/kimi-tui-startup.test.ts',
            'test/tui/components/editor/image-preview.test.ts',
            ...(project.test.name === 'cli' ? ['test/cli/login.test.ts', 'test/cli/run-shell.test.ts'] : []),
          ],
          setupFiles: [...project.test.setupFiles, resolve(import.meta.dirname, 'listeners.ts')],
        },
      })),
    ],
  },
});
