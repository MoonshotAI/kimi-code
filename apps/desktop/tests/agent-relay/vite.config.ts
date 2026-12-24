import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import desktop from '../../vite.renderer.config';

const fixture = fileURLToPath(new URL('.', import.meta.url));
export default defineConfig({
  ...desktop,
  plugins: [{
    name: 'isolated-agent-example', enforce: 'pre',
    transform(source, id) {
      if (!id.includes('/src/renderer/') || !id.includes('.vue') || !source.includes('/client/client')) return;
      return source.replaceAll(/from ['"](?:\.\.\/)+client\/client['"]/g, `from '${resolve(fixture, 'client.ts')}'`);
    },
    load(id) {
      if (id === resolve(desktop.root!, 'main.ts')) return `import ${JSON.stringify(resolve(fixture,'mount.ts'))}`;
    },
  }, ...(desktop.plugins ?? [])],
  server: { host: '127.0.0.1', fs: { allow: [resolve(fixture, '../../../..')] }, hmr: false },
  build: { ...desktop.build, minify: false, outDir: resolve(fixture, '.out'), rollupOptions: { input: resolve(desktop.root!, 'index.html') } },
});
