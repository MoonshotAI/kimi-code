import { readFileSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const contentTypes = new Map([
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.pfb', 'application/x-font-type1'],
  ['.ttf', 'font/ttf'],
  ['.wasm', 'application/wasm'],
]);

export function documentPreviewAssetsPlugin(): Plugin {
  const packageFile = new URL(import.meta.resolve('pdfjs-dist/package.json'));
  const { version } = JSON.parse(readFileSync(packageFile, 'utf8')) as { version: string };
  const packageDir = fileURLToPath(new URL('.', packageFile));
  const assetPath = `document-preview/pdfjs-${version}/`;
  const assets = new Map(
    ['build/pdf.worker.min.mjs', 'legacy/build/pdf.worker.min.mjs'].map((file) => [file, join(packageDir, file)]),
  );
  for (const directory of ['cmaps', 'standard_fonts', 'wasm']) {
    for (const entry of readdirSync(join(packageDir, directory), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = join(entry.parentPath, entry.name);
      assets.set(relative(packageDir, file).split(sep).join('/'), file);
    }
  }

  return {
    name: 'kimi-document-preview-assets',
    config() {
      return {
        define: { __KIMI_DOCUMENT_PREVIEW_ASSET_PATH__: JSON.stringify(assetPath) },
        optimizeDeps: { exclude: ['emf-converter'] },
        build: { assetsDir: 'assets', rollupOptions: { external: ['@napi-rs/canvas'] } },
      };
    },
    async generateBundle() {
      await Promise.all(Array.from(assets, async ([fileName, file]) => {
        this.emitFile({ type: 'asset', fileName: `${assetPath}${fileName}`, source: await readFile(file) });
      }));
    },
    configureServer(server) {
      const prefix = `${server.config.base}${assetPath}`;
      server.middlewares.use((req, res, next) => {
        const path = req.url?.split('?', 1)[0];
        if (!path?.startsWith(prefix) || (req.method !== 'GET' && req.method !== 'HEAD')) {
          next();
          return;
        }
        const file = assets.get(path.slice(prefix.length));
        if (file === undefined) {
          res.writeHead(404).end();
          return;
        }
        void readFile(file).then((contents) => {
          res.setHeader('Content-Type', contentTypes.get(extname(file)) ?? 'application/octet-stream');
          res.setHeader('Content-Length', contents.byteLength);
          res.end(contents);
        }).catch(next);
      });
    },
  };
}
