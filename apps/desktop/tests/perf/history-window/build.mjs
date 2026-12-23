import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../../../package.json', import.meta.url));
const { build } = await import(require.resolve('vite'));
const root = fileURLToPath(new URL('.', import.meta.url));
const fixtureClient = resolve(root, 'client.mjs');
const clientLayer = fileURLToPath(new URL('../../../src/renderer/client/', import.meta.url));
const clientEntries = new Set(['client', 'client/index', 'client/index.ts'].map((entry) => resolve(clientLayer, entry)));
await build({
  configFile: fileURLToPath(new URL(process.env.PERF_WEB ? '../../../vite.web.config.ts' : '../../../vite.renderer.config.ts', import.meta.url)),
  root,
  base: './',
  plugins: [{
    name: 'history-fixture-client', enforce: 'pre',
    options(options) {
      return { ...options, input: { main: resolve(root, 'index.html') } };
    },
    resolveId(id, importer) {
      if (importer === undefined || importer === fixtureClient || importer.startsWith(clientLayer) || !id.startsWith('.')) return;
      if (clientEntries.has(resolve(dirname(importer), id))) return fixtureClient;
    },
    transform(source, id) {
      if (process.argv[2] === 'baseline' && id.endsWith('/chat/ConversationPane.vue')) {
        return source.replace(/:window-history="[^"]*"/g, ':window-history="false"');
      }
    },
  }],
  build: { outDir: resolve(process.argv[3]), emptyOutDir: true, rollupOptions: { input: { main: resolve(root, 'index.html') } } },
});
