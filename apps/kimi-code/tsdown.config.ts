import { resolve } from 'node:path';

import { defineConfig, type UserConfig } from 'tsdown';

import { rawTextPlugin } from '../../build/raw-text-plugin.mjs';
import { esmEntryAlias } from '../../build/esm-entry-alias.mjs';
import { BUILT_IN_CATALOG_DEFINE, builtInCatalogDefine } from './scripts/built-in-catalog.mjs';

const appRoot = import.meta.dirname;

const shared: UserConfig = {
  format: ['esm'],
  outDir: 'dist',
  clean: true,
  dts: false,
  hash: false,
  alias: {
    ...esmEntryAlias,
    '@': resolve(appRoot, 'src'),
  },
  deps: {
    onlyBundle: false,
  },
};

export default defineConfig([
  {
    ...shared,
    entry: ['./src/launcher.ts'],
    banner: { js: '#!/usr/bin/env node' },
    outputOptions: {
      codeSplitting: false,
      entryFileNames: 'main.mjs',
    },
  },
  {
    ...shared,
    entry: ['./src/main.ts'],
    banner: {
      js: [
        "import { fileURLToPath as __cjsShimFileURLToPath } from 'node:url';",
        "import { dirname as __cjsShimDirname } from 'node:path';",
        'const __filename = __cjsShimFileURLToPath(import.meta.url);',
        'const __dirname = __cjsShimDirname(__filename);',
      ].join('\n'),
    },
    plugins: [rawTextPlugin()],
    define: {
      [BUILT_IN_CATALOG_DEFINE]: builtInCatalogDefine(),
    },
    outputOptions: {
      codeSplitting: false,
      entryFileNames: 'app.mjs',
    },
  },
]);
