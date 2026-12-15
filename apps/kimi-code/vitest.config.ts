import { defineConfig } from 'vitest/config';

import { kimiCodeProjects } from './vitest.projects';

export default defineConfig({
  test: {
    projects: kimiCodeProjects,
  },
});
