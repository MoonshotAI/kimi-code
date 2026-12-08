import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer, get, type IncomingMessage, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { duplexPair } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { build, createServer, loadConfigFromFile, normalizePath, type InlineConfig } from 'vite';
import { expect, onTestFinished, test, vi } from 'vitest';

const pdfPackage = new URL(import.meta.resolve('pdfjs-dist/package.json'));
const { version } = JSON.parse(await readFile(pdfPackage, 'utf8')) as { version: string };
const assetPath = `document-preview/pdfjs-${version}/`;
const assetResolver = normalizePath(fileURLToPath(new URL(
  '../../../packages/app-components/src/lib/documentPreviewAssets.ts',
  import.meta.url,
)));

const assets = [
  ['build/pdf.worker.min.mjs', 'text/javascript'],
  ['legacy/build/pdf.worker.min.mjs', 'text/javascript'],
  ['cmaps/78-EUC-H.bcmap', 'application/octet-stream'],
  ['standard_fonts/LiberationSans-Regular.ttf', 'font/ttf'],
  ['standard_fonts/FoxitSerif.pfb', 'application/x-font-type1'],
  ['wasm/openjpeg.wasm', 'application/wasm'],
  ['wasm/openjpeg_nowasm_fallback.js', 'text/javascript'],
] as const;

const hosts = [
  { target: 'renderer', base: '/', pageUrl: 'app://renderer/index.html' },
  { target: 'web', base: '/remote/kimi/', pageUrl: 'https://example.test/remote/kimi/index.html' },
];

async function loadFixtureConfig(target: string, root: string, base: string, command: 'build' | 'serve') {
  const configFile = fileURLToPath(new URL(`../vite.${target}.config.ts`, import.meta.url));
  const loaded = await loadConfigFromFile({ command, mode: 'test' }, configFile);
  if (!loaded) throw new Error(`Unable to load ${configFile}`);
  return {
    ...loaded.config,
    configFile: false,
    logLevel: 'silent',
    root,
    publicDir: false,
    base,
  } satisfies InlineConfig;
}

async function requestAsset(server: Server, path: string) {
  const [client, peer] = duplexPair();
  server.emit('connection', peer);
  try {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      get({ path, createConnection: () => client }, resolve).on('error', reject);
    });
    return {
      status: response.statusCode,
      mime: response.headers['content-type'],
      contents: await buffer(response),
    };
  } finally {
    client.destroy();
    peer.destroy();
  }
}

test.each(hosts)('$target build emits versioned PDF files for its runtime URL', async ({ target, base, pageUrl }) => {
  vi.stubEnv('NODE_ENV', 'production');
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const root = await mkdtemp(join(await realpath(tmpdir()), 'kimi-pdf-assets-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const entry = join(root, 'index.html');
  await Promise.all([
    writeFile(entry, '<script type="module" src="./entry.js"></script>'),
    writeFile(join(root, 'entry.js'), `
      import { resolveDocumentPreviewAssetRoot } from ${JSON.stringify(assetResolver)};
      resolveDocumentPreviewAssetRoot(moduleUrl, new URL(import.meta.env.BASE_URL, document.baseURI), import.meta.env.PROD).href;
    `),
  ]);
  const config = await loadFixtureConfig(target, root, base, 'build');
  const outDir = join(root, 'dist');
  await build({
    ...config,
    build: {
      ...config.build,
      outDir,
      minify: false,
      modulePreload: false,
      rollupOptions: { input: entry },
    },
  });

  const html = await readFile(join(outDir, 'index.html'), 'utf8');
  const src = /src="([^"]+\.js)"/.exec(html)?.[1];
  expect(src).toMatch(/\/assets\/index-.*\.js$/);
  const moduleUrl = new URL(src!, pageUrl);
  const script = await readFile(join(outDir, moduleUrl.pathname.slice(base.length)), 'utf8');
  const deployments = [{ moduleUrl: moduleUrl.href, pageUrl, assetBase: base }];
  if (target === 'web') {
    const relayBase = '/coding-relay/devices/workstation';
    const relayPage = new URL(`${relayBase}/sessions/session-id`, pageUrl);
    const relayModule = new URL(`${relayBase}${src}`, relayPage);
    deployments.push({ moduleUrl: relayModule.href, pageUrl: relayPage.href, assetBase: `${relayBase}${base}` });
  }
  for (const deployment of deployments) {
    expect(runInNewContext(script, { URL, moduleUrl: deployment.moduleUrl, document: { baseURI: deployment.pageUrl } })).toBe(
      new URL(`${deployment.assetBase}${assetPath}`, deployment.pageUrl).href,
    );
  }
  for (const [file] of assets) {
    const expected = await readFile(new URL(file, pdfPackage));
    const emitted = await readFile(join(outDir, assetPath, file));
    expect(emitted.equals(expected), file).toBe(true);
  }
}, 15_000);

test.each(hosts)('$target dev serves only the mapped PDF assets at its base', async ({ target, base }) => {
  const config = await loadFixtureConfig(target, tmpdir(), base, 'serve');
  const server = await createServer({
    ...config,
    server: { ...config.server, middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  onTestFinished(() => server.close());
  const httpServer = createHttpServer(server.middlewares);
  const assetBase = `${base}${assetPath}`;

  for (const [file, mime] of assets) {
    const response = await requestAsset(httpServer, `${assetBase}${file}`);
    expect(response.status, file).toBe(200);
    expect(response.mime, file).toContain(mime);
    const expected = await readFile(new URL(file, pdfPackage));
    expect(response.contents.equals(expected), file).toBe(true);
  }
  const unmapped = await requestAsset(httpServer, `${assetBase}build/pdf.min.mjs`);
  expect(unmapped.status).toBe(404);
});
