import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../../../package.json', import.meta.url));
const { build } = await import(require.resolve('vite'));
const root = fileURLToPath(new URL('.', import.meta.url));
const fixtureComposables = resolve(root, 'composables.mjs');
const clientLayer = fileURLToPath(new URL('../../../src/renderer/client/', import.meta.url));
const composablesEntries = new Set(['composables', 'composables/index', 'composables/index.ts'].map((entry) => resolve(clientLayer, entry)));
await build({
  configFile: fileURLToPath(new URL('../../../vite.renderer.config.ts', import.meta.url)),
  root,
  base: './',
  logLevel: 'warn',
  plugins: [{
    name: 'layout-jitter-client', enforce: 'pre',
    options(options) {
      return { ...options, input: { main: resolve(root, 'index.html') } };
    },
    resolveId(id, importer) {
      if (importer === undefined || importer === fixtureComposables || importer.startsWith(clientLayer) || !id.startsWith('.')) return;
      if (composablesEntries.has(resolve(dirname(importer), id))) return fixtureComposables;
    },
  }],
  build: { outDir: resolve(process.argv[2]), emptyOutDir: true, rollupOptions: { input: { main: resolve(root, 'index.html') } } },
});
