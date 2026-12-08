import { configDefaults, defineConfig, mergeConfig } from 'vitest/config';

import base from './vitest.config';

export default mergeConfig(
  base,
  defineConfig({
    test: { exclude: [...configDefaults.exclude, 'test/integration/conversation/testkit-model.test.ts'] },
  }),
);
