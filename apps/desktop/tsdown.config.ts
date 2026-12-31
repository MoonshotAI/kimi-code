import { defineConfig, type UserConfig } from 'tsdown';
import { esmEntryAlias } from '../../build/esm-entry-alias.mjs';
import { browserAotPlugin } from './scripts/browser-aot-plugin.mjs';
import { rawTextPlugin } from './scripts/raw-text-plugin.mjs';
import { KIMI_CORE_VERSION } from './scripts/kimi-core-version.mjs';
import { HOST_COMPAT } from './scripts/pr-preview-compat.mjs';

const isDev = process.env.KIMI_DESKTOP_DEV === '1';
const isPreviewBundle = process.env.KIMI_DESKTOP_PREVIEW_BUNDLE === '1';
const nativeExternals = ['electron', 'node-pty', 'electron-updater', 'canvas', 'bufferutil', 'utf-8-validate'];

const entries: Record<string, Record<string, string>> = {
  main: { main: 'src/main/app/index.ts', engine: 'src/engine/entry.ts' },
  preload: { preload: 'src/main/ipc/preload.ts' },
  'browser-receipt-worker': { 'browser-receipt-worker': 'src/main/browser/browser-receipt-worker.ts' },
  'node-repl-worker': { 'node-repl-worker': 'src/engine/node-repl/node-repl-worker.ts' },
  'browser-control-preload': { 'browser-control-preload': 'src/main/browser/browser-control-preload.ts' },
  'browser-overlay-preload': { 'browser-overlay-preload': 'src/main/browser/browser-overlay-preload.ts' },
  'browser-toast-preload': { 'browser-toast-preload': 'src/main/browser/browser-toast-preload.ts' },
  shotPreload: { shotPreload: 'src/main/screenshot/screenshot-overlay-preload.ts' },
  shotPinPreload: { shotPinPreload: 'src/main/screenshot/screenshot-pin-preload.ts' },
};

export default defineConfig(Object.entries(entries).map(([name, entry]): UserConfig => ({
  entry,
  format: ['cjs'],
  platform: 'node',
  target: 'node20',
  outDir: 'out',
  clean: name === 'main',
  dts: false,
  minify: !isDev,
  fixedExtension: true,
  outputOptions: {
    ...(name === 'main' ? {} : { codeSplitting: false }),
    ...(isPreviewBundle ? { dynamicImportInCjs: false } : {}),
  },
  plugins: [rawTextPlugin(), ...(name.includes('preload') ? [browserAotPlugin()] : [])],
  alias: esmEntryAlias,
  define: {
    __KIMI_CORE_VERSION__: JSON.stringify(KIMI_CORE_VERSION),
    __KIMI_HOST_COMPAT__: JSON.stringify(HOST_COMPAT),
  },
  deps: {
    alwaysBundle: isPreviewBundle
      ? [/^(?!electron$|node-pty$|electron-updater$|canvas$|bufferutil$|utf-8-validate$)/]
      : [/^@moonshot-ai\//, /^typebox(?:\/|$)/],
    neverBundle: nativeExternals,
    onlyBundle: false,
  },
})));
