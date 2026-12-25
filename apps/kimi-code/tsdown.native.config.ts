import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { resolve } from 'node:path';

import { defineConfig, type UserConfig } from 'tsdown';

import { rawTextPlugin } from '../../build/raw-text-plugin.mjs';
import { esmEntryAlias } from '../../build/esm-entry-alias.mjs';
import { BUILT_IN_CATALOG_DEFINE, builtInCatalogDefine } from './scripts/built-in-catalog.mjs';

const appRoot = import.meta.dirname;
const packageJson = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf-8'),
) as { version: string };

const builtins = new Set([
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
]);
const optionalNativeDependencies = new Set(['cpu-features']);

function shouldAlwaysBundle(id: string): boolean {
  if (builtins.has(id) || id.startsWith('node:')) return false;
  if (optionalNativeDependencies.has(id)) return false;
  return true;
}

function buildTarget(): string {
  return process.env['KIMI_CODE_BUILD_TARGET'] ?? `${process.platform}-${process.arch}`;
}

const shared = {
  format: ['cjs'],
  outDir: 'dist-native/intermediates',
  dts: false,
  fixedExtension: true,
  hash: false,
  platform: 'node',
  target: 'node24',
  banner: {
    js: [
      '#!/usr/bin/env node',
      "const __non_webpack_require__ = require('node:module').createRequire(__filename);",
    ].join('\n'),
  },
  plugins: [rawTextPlugin()],
  alias: {
    ...esmEntryAlias,
    '@': resolve(appRoot, 'src'),
  },
  define: {
    [BUILT_IN_CATALOG_DEFINE]: builtInCatalogDefine(),
    __KIMI_CODE_VERSION__: JSON.stringify(packageJson.version),
    __KIMI_CODE_CHANNEL__: JSON.stringify(process.env['KIMI_CODE_CHANNEL'] ?? ''),
    __KIMI_CODE_COMMIT__: JSON.stringify(process.env['KIMI_CODE_COMMIT'] ?? ''),
    __KIMI_CODE_BUILD_TARGET__: JSON.stringify(buildTarget()),
    __KIMI_CODE_NATIVE_BUNDLE__: 'true',
  },
  deps: {
    alwaysBundle: shouldAlwaysBundle,
    neverBundle: [...optionalNativeDependencies],
    onlyBundle: false,
  },
  checks: {
    legacyCjs: false,
  },
} satisfies UserConfig;

export default defineConfig([
  {
    ...shared,
    entry: ['./src/main.ts'],
    clean: true,
    outputOptions: { codeSplitting: false, entryFileNames: 'main.cjs' },
  },
  {
    ...shared,
    entry: ['./src/early-input/native.ts'],
    clean: false,
    outputOptions: { codeSplitting: false, entryFileNames: 'early.cjs' },
  },
]);
