import { defineConfig } from 'vitest/config';

import { desktopProjects } from './vitest.projects';

export default defineConfig({
  test: {
    projects: desktopProjects,
  },
});
