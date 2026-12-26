import { defineConfig } from 'tsdown';

import { rawTextPlugin } from '../../../build/raw-text-plugin.mjs';
import { esmEntryAlias } from '../../../build/esm-entry-alias.mjs';

export default defineConfig({
  entry: { server: 'src/index.ts' },
  format: ['esm'],
  outDir: 'dist',
  clean: true,
  plugins: [rawTextPlugin()],
  alias: esmEntryAlias,
  deps: {
    alwaysBundle: [/^@moonshot-ai\/agent-core-v2/],
  },
});
