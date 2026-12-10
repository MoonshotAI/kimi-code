import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, _electron as electron, expect } from '@playwright/test';
import { build, preview } from 'vite';
import { kimiRendererViteConfig } from '@moonshot-ai/vite-preset';
import { documentPreviewAssetsPlugin } from './document-preview-assets.ts';

const mode = process.argv[2] ?? '--web';
assert(['--web', '--electron', '--all'].includes(mode), 'Usage: verify-document-preview.mjs [--web|--electron|--all]');
assert(process.argv.length <= 3, 'Unexpected command arguments');
const repository = fileURLToPath(new URL('../../../', import.meta.url));
const fixtures = resolve(repository, 'packages/app-components/test/fixtures/document-preview');
const names = ['report.docx', 'style-escape.docx', 'external-html.docx', 'damaged.docx', 'budget.xlsx', 'slides.pptx', 'report.pdf', 'cmap.pdf', 'encrypted.pdf', 'records.csv'];
await mkdir(resolve(repository, '.tmp'), { recursive: true });
const output = await mkdtemp(resolve(repository, '.tmp/document-preview-'));
const dist = resolve(output, 'dist');
const hashes = Object.fromEntries(await Promise.all(names.map(async (name) => [
  name, createHash('sha256').update(await readFile(resolve(fixtures, name))).digest('hex'),
])));
console.log(`Document preview evidence: ${output}`);

const component = resolve(repository, 'packages/app-components/src/DocumentPreview.vue');
await writeFile(resolve(output, 'index.html'), '<!doctype html><html><head><meta charset="UTF-8"><title>Document preview acceptance</title></head><body><div id="app"></div><script type="module" src="./main.js"></script></body></html>');
await writeFile(resolve(output, 'main.js'), `
import { createApp, h, shallowRef } from ${JSON.stringify(fileURLToPath(import.meta.resolve('vue/dist/vue.runtime.esm-bundler.js')))};
import { createKimiI18n } from ${JSON.stringify(fileURLToPath(import.meta.resolve('@moonshot-ai/app-i18n')))};
import DocumentPreview from ${JSON.stringify(component)};
import { selectContentsOf } from ${JSON.stringify(resolve(repository, 'packages/app-core/src/lib/transcriptSelectAll.ts'))};
import { selectionQuoteAnchor, captureQuoteSource, PANEL_QUOTE_CONTAINER } from ${JSON.stringify(resolve(repository, 'packages/app-client/src/lib/quoteSelection.ts'))};
const current = shallowRef(null);
const names = ${JSON.stringify(names)};
const i18n = createKimiI18n({ locale: 'zh' });
document.documentElement.dataset.colorScheme = 'light';
async function load(name, path = name, mime) {
  const response = await fetch(new URL('./fixtures/' + name, location.href));
  if (!response.ok) throw new Error('Fixture request failed: ' + response.status);
  current.value = { path, mime, blob: await response.blob() };
}
const app = createApp({ render: () => h('main', { class: 'file-preview', style: 'height:95vh;display:flex;flex-direction:column' }, [
  h('nav', { class: 'preview-host-probe' }, names.map(name => h('button', { onClick: () => load(name) }, name))),
  h('nav', [
    h('button', { onClick: () => load('records.csv', 'f_csv_result', 'text/csv') }, 'Stored CSV result'),
    ...['zh', 'en'].map(locale => h('button', { onClick: () => { i18n.global.locale.value = locale; } }, locale)),
    ...['light', 'dark'].map(theme => h('button', { onClick: () => { document.documentElement.dataset.colorScheme = theme; } }, theme)),
    h('button', { onClick: () => selectContentsOf(document.querySelector('[data-panel-content]')) }, 'Select content'),
    h('button', { onClick: () => {
      const selection = document.getSelection();
      document.body.dataset.quote = JSON.stringify({ anchor: selectionQuoteAnchor(selection, PANEL_QUOTE_CONTAINER), source: captureQuoteSource(selection, current.value.path) });
    } }, 'Capture quote'),
  ]),
  current.value ? h(DocumentPreview, current.value) : null,
]) });
app.use(i18n);
app.mount('#app');
`);
const preset = kimiRendererViteConfig({ root: output, iconsDir: resolve(repository, 'packages/app-ui/src/icons/kimi') });
await build({
  ...preset,
  configFile: false,
  base: './',
  logLevel: 'warn',
  resolve: { alias: { vue: fileURLToPath(import.meta.resolve('vue/dist/vue.runtime.esm-bundler.js')) } },
  plugins: [...(preset.plugins ?? []), documentPreviewAssetsPlugin()],
  build: { ...preset.build, outDir: dist, emptyOutDir: true },
});
await cp(fixtures, resolve(dist, 'fixtures'), { recursive: true });

async function assertPdfPainted(body, timeout = 30_000) {
  await expect.poll(() => body.locator('canvas').evaluateAll((canvases) => canvases.map((canvas, pageIndex) => {
    const text = canvas.parentElement.querySelector('.ofv-pdf-text-layer')?.textContent ?? '';
    if (![/第一页.*巡检概览/, /第二页.*处理结果/][pageIndex]?.test(text)) return false;
    if (canvas.width === 0 || canvas.height === 0) return false;
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let dark = false;
    let light = false;
    let colored = false;
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index + 3] === 0) continue;
      dark ||= pixels[index] < 100 && pixels[index + 1] < 100 && pixels[index + 2] < 100;
      light ||= pixels[index] > 240 && pixels[index + 1] > 240 && pixels[index + 2] > 240;
      colored ||= Math.max(pixels[index], pixels[index + 1], pixels[index + 2]) - Math.min(pixels[index], pixels[index + 1], pixels[index + 2]) > 70;
      if (dark && light && colored) return true;
    }
    return false;
  })), { timeout, message: 'Both PDF pages must paint text, paper, and the embedded image' }).toEqual([true, true]);
}

async function verifyFormats(page, label) {
  page.setDefaultTimeout(30_000);
  const body = page.locator('.document-preview-surface .fp-body[data-panel-content]');
  await page.getByRole('button', { name: 'report.docx', exact: true }).click();
  await expect(body.getByText('样品巡检记录', { exact: true })).toBeVisible();
  await expect(body.getByRole('cell', { name: '已核对', exact: true })).toBeVisible();
  const documentImage = body.locator('img').first();
  await expect(documentImage).toBeVisible();
  await expect(documentImage).toHaveJSProperty('naturalWidth', 240);
  assert.equal(await page.locator('.ofv-toolbar').evaluate(element => getComputedStyle(element).userSelect), 'none');
  await page.getByRole('button', { name: 'Select content', exact: true }).click();
  const documentSelection = await page.evaluate(() => document.getSelection().toString());
  assert(documentSelection.includes('样品巡检记录') && documentSelection.includes('已核对'));
  assert(!documentSelection.includes('Select content'), 'DOCX select all must exclude application controls');
  await page.getByRole('button', { name: 'Capture quote', exact: true }).click();
  const documentQuote = await page.evaluate(() => JSON.parse(document.body.dataset.quote));
  assert.equal(documentQuote.anchor?.quote, documentSelection.trim());
  assert.equal(documentQuote.source, 'report.docx');
  await page.screenshot({ path: resolve(output, `${label}-docx.png`) });

  await page.getByRole('button', { name: 'style-escape.docx', exact: true }).click();
  await expect(body.getByText('样品巡检记录', { exact: true })).toBeVisible();
  assert.equal(await page.evaluate(() => document.querySelector('.ofv-docx-style-container')), null, 'Generated DOCX styles must not be attached to the application document');
  await expect(body.locator('.ofv-docx-style-container')).toHaveCount(1);
  const escapedStyles = await page.evaluate(() => [document.body, document.querySelector('.preview-host-probe')].map(element => getComputedStyle(element).getPropertyValue('--docx-style-escape').trim()));
  assert.deepEqual(escapedStyles, ['', ''], 'DOCX styles must not affect the application body or controls');

  await page.getByRole('button', { name: 'external-html.docx', exact: true }).click();
  await expect(body.getByText('样品巡检记录', { exact: true })).toBeVisible();
  await expect(body.locator('iframe')).toHaveCount(0);
  await expect(body.locator('img[src^="http:"] , img[src^="https:"]')).toHaveCount(0);

  await page.getByRole('button', { name: 'budget.xlsx', exact: true }).click();
  await expect(body.getByRole('cell', { name: '270.00', exact: true })).toBeVisible();
  await expect(body.getByRole('cell', { name: '1,234.50', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Select content', exact: true }).click();
  const sheetSelection = await page.evaluate(() => document.getSelection().toString());
  assert(sheetSelection.includes('270.00') && sheetSelection.includes('1,234.50'));
  assert(!sheetSelection.includes('备注'), 'Select all must exclude the inactive sheet tab');
  await writeFile(resolve(output, `${label}-xlsx-selection.txt`), sheetSelection);
  await page.screenshot({ path: resolve(output, `${label}-xlsx.png`) });
  await body.getByRole('tab', { name: '备注', exact: true }).click();
  await expect(body.getByRole('cell', { name: '单独打包', exact: true })).toBeVisible();
  await expect(body.getByRole('tab', { name: '备注', exact: true })).toHaveAttribute('aria-selected', 'true');

  await page.getByRole('button', { name: 'slides.pptx', exact: true }).click();
  await expect(body.getByText('分区巡检', { exact: true }).first()).toBeVisible();
  await expect(body.getByText('结果汇总', { exact: true }).first()).toBeVisible();
  const slideImages = body.locator('img');
  await expect(slideImages).toHaveCount(2);
  for (const image of await slideImages.all()) {
    await expect(image).toBeVisible();
    await expect(image).toHaveJSProperty('naturalWidth', 240);
  }
  await page.screenshot({ path: resolve(output, `${label}-pptx.png`) });

  await page.getByRole('button', { name: 'report.pdf', exact: true }).click();
  await expect(body.getByText(/第一页.*巡检概览/)).toBeVisible();
  await expect(body.getByText(/第二页.*处理结果/)).toBeVisible();
  await expect(body.locator('canvas')).toHaveCount(2);
  await assertPdfPainted(body);
  await page.getByRole('button', { name: 'Select content', exact: true }).click();
  const pdfSelection = await page.evaluate(() => document.getSelection().toString());
  assert(pdfSelection.includes('巡检概览') && pdfSelection.includes('处理结果'));
  assert(!/\/\s*2/.test(pdfSelection), 'Select all must exclude the PDF page counter');
  await writeFile(resolve(output, `${label}-pdf-selection.txt`), pdfSelection);
  await page.screenshot({ path: resolve(output, `${label}-pdf.png`) });

  await page.getByRole('button', { name: 'cmap.pdf', exact: true }).click();
  await expect(body.getByText('本地字体资源验证', { exact: true })).toBeVisible();
  await expect(body.locator('canvas')).toHaveCount(1);
  await page.screenshot({ path: resolve(output, `${label}-pdf-cmap.png`) });

  await page.getByRole('button', { name: 'records.csv', exact: true }).click();
  const multiline = body.getByRole('cell').filter({ hasText: '第一行,含逗号' });
  await expect(multiline).toHaveCount(1);
  assert.equal(await multiline.textContent(), '第一行,含逗号\n第二行含"引号"');
  await page.getByRole('button', { name: 'Select content', exact: true }).click();
  const csvSelection = await page.evaluate(() => document.getSelection().toString());
  assert(csvSelection.includes('第一行,含逗号') && csvSelection.includes('第二行含"引号"'));
  assert(!/大表格窗口化渲染|上 200 行|下 200 行|左 80 列|右 80 列/.test(csvSelection), 'Select all must exclude sheet navigation controls');
  await writeFile(resolve(output, `${label}-csv-selection.txt`), csvSelection);
  await page.screenshot({ path: resolve(output, `${label}-csv-first.png`) });
  const originalCsv = await body.elementHandle();
  assert(originalCsv);
  await page.getByRole('button', { name: 'Stored CSV result', exact: true }).click();
  await page.waitForFunction(element => !element.isConnected, originalCsv);
  await expect(multiline).toHaveCount(1);
  assert.equal(await multiline.textContent(), '第一行,含逗号\n第二行含"引号"');
  await page.screenshot({ path: resolve(output, `${label}-csv-stored.png`) });
  const next = body.getByRole('button', { name: '下 200 行', exact: true });
  let windows = 0;
  let crossed2000 = false;
  while (await next.isEnabled()) {
    await next.click();
    windows += 1;
    assert(windows <= 20, 'CSV navigation must reach its end');
    crossed2000 ||= await body.getByRole('cell', { name: '样品 2000', exact: true }).count() === 1;
  }
  assert(crossed2000, 'CSV navigation must include records after the first 2,000');
  await expect(body.getByRole('cell', { name: '最后一条', exact: true })).toBeVisible();
  await expect(body.getByRole('cell', { name: '样品 2503', exact: true })).toBeVisible();
  await page.screenshot({ path: resolve(output, `${label}-csv-last.png`) });

  await page.getByRole('button', { name: 'damaged.docx', exact: true }).click();
  await expect(body.getByText('DOCX 内容解析失败，文件可能已损坏或不是有效的 DOCX。', { exact: true })).toBeVisible();
  await expect(body.getByText('样品巡检记录', { exact: true })).toHaveCount(0);
  await expect(body.locator('table, canvas, img')).toHaveCount(0);
  await expect(page.getByRole('status')).toHaveCount(0);
  const damagedMessage = await body.innerText();
  await page.screenshot({ path: resolve(output, `${label}-damaged-docx.png`) });

  await page.getByRole('button', { name: 'encrypted.pdf', exact: true }).click();
  await expect(body.getByText('PDF 已加密，无法在线预览', { exact: true })).toBeVisible();
  await expect(body.getByText('请下载后使用密码打开，或上传解密后的 PDF 文件。', { exact: true })).toBeVisible();
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await expect(body.getByRole('textbox')).toHaveCount(0);
  await expect(body.locator('canvas, iframe')).toHaveCount(0);
  await expect(page.getByRole('status')).toHaveCount(0);
  const encryptedMessage = await body.innerText();
  await writeFile(resolve(output, `${label}-error-states.json`), JSON.stringify({ damagedMessage, encryptedMessage }, null, 2));
  await page.screenshot({ path: resolve(output, `${label}-encrypted-pdf.png`) });

  await page.getByRole('button', { name: 'report.docx', exact: true }).click();
  for (const language of ['zh', 'en']) {
    await page.getByRole('button', { name: language, exact: true }).click();
    for (const theme of ['light', 'dark']) {
      await page.getByRole('button', { name: theme, exact: true }).click();
      await expect(body.getByText('样品巡检记录', { exact: true })).toBeVisible();
      await expect(page.locator('.document-preview-surface')).toHaveClass(new RegExp(`ofv-theme-${theme}`));
      await expect(page.getByRole('button', { name: language === 'zh' ? '放大' : 'Zoom in', exact: true })).toBeVisible();
      await page.screenshot({ path: resolve(output, `${label}-${language}-${theme}.png`) });
    }
  }
  await expect(page.getByRole('alert')).toHaveCount(0);
}

async function verifyPdfPaintAssertion(page, label) {
  const markup = '<main>' + ['第一页 巡检概览', '第二页 处理结果'].map(text =>
    `<section><canvas width="3" height="1"></canvas><div class="ofv-pdf-text-layer">${text}</div></section>`,
  ).join('') + '</main>';
  await page.setContent(markup);
  await page.evaluate(() => {
    globalThis.pdfPaintSampled = false;
    const original = CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData = function(...args) {
      const result = original.apply(this, args);
      globalThis.pdfPaintSampled = true;
      return result;
    };
    globalThis.restorePixelSampler = () => { CanvasRenderingContext2D.prototype.getImageData = original; };
  });
  const result = assertPdfPainted(page.locator('main')).then(() => null, error => error);
  await page.waitForFunction(() => globalThis.pdfPaintSampled, undefined, { timeout: 30_000 });
  await page.evaluate(() => {
    globalThis.restorePixelSampler();
    for (const canvas of document.querySelectorAll('canvas')) {
      const replacement = canvas.cloneNode();
      canvas.replaceWith(replacement);
      const context = replacement.getContext('2d');
      for (const [index, color] of ['black', 'white', 'red'].entries()) {
        context.fillStyle = color;
        context.fillRect(index, 0, 1, 1);
      }
    }
  });
  const error = await result;
  assert.equal(error, null, 'PDF assertion must wait for replacement canvases to finish painting');
  const rejected = [];
  for (const variant of ['blank', 'missing-page', 'missing-text', 'missing-image', 'no-pages']) {
    await page.setContent(markup);
    await page.evaluate(variant => {
      for (const canvas of document.querySelectorAll('canvas')) {
        const context = canvas.getContext('2d');
        for (const [index, color] of ['black', 'white', 'red'].entries()) {
          context.fillStyle = color;
          context.fillRect(index, 0, 1, 1);
        }
      }
      if (variant === 'blank') document.querySelector('canvas').getContext('2d').clearRect(0, 0, 3, 1);
      if (variant === 'missing-page') document.querySelector('section').remove();
      if (variant === 'missing-text') document.querySelector('.ofv-pdf-text-layer').remove();
      if (variant === 'missing-image') {
        const context = document.querySelector('canvas').getContext('2d');
        context.fillStyle = 'white';
        context.fillRect(2, 0, 1, 1);
      }
      if (variant === 'no-pages') document.querySelector('main').replaceChildren();
    }, variant);
    await assert.rejects(() => assertPdfPainted(page.locator('main'), 150), /Both PDF pages/);
    rejected.push(variant);
  }
  await writeFile(resolve(output, `${label}-pdf-paint-assertions.json`), JSON.stringify({ delayedReplacement: 'passed', rejected }, null, 2));
}

function isAllowed(url, base) {
  return url.startsWith(base) || url.startsWith('blob:') || url.startsWith('data:');
}

async function verifyContext(context, page, url, label, nativeNetwork) {
  const requests = [];
  const external = [];
  const errors = [];
  context.on('request', (request) => requests.push(request.url()));
  page.on('pageerror', (error) => errors.push(error.message));
  await context.route('**/*', async (route) => {
    if (isAllowed(route.request().url(), url)) await route.continue();
    else {
      external.push(route.request().url());
      await route.abort();
    }
  });
  try {
    await verifyPdfPaintAssertion(page, label);
    await page.goto(url);
    await verifyFormats(page, label);
    if (nativeNetwork) {
      const network = await nativeNetwork();
      requests.push(...network.requests);
      external.push(...network.external);
    }
    assert.deepEqual(errors, [], 'Browser runtime errors');
    assert.deepEqual(external, [], 'Third-party requests must not be made');
    assert(requests.some((request) => request.startsWith(url) && request.includes('/document-preview/pdfjs-') && request.endsWith('/pdf.worker.min.mjs')), 'PDF must load the bundled worker');
    assert(requests.some((request) => request.startsWith(url) && request.includes('/document-preview/pdfjs-') && request.includes('/cmaps/') && request.endsWith('.bcmap')), 'PDF must load the bundled CMap');
  } finally {
    await writeFile(resolve(output, `${label}-requests.json`), JSON.stringify({ requests, external, errors }, null, 2));
  }
}

try {
  if (mode !== '--electron') {
    const server = await preview({ configFile: false, root: output, base: '/remote/kimi/', build: { outDir: dist }, preview: { host: '127.0.0.1', port: 0 } });
    let browser;
    try {
      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
      await verifyContext(context, await context.newPage(), server.resolvedUrls.local[0], 'web');
      console.log('Web document preview passed');
    } finally {
      await browser?.close();
      await new Promise((done, reject) => server.httpServer.close((error) => error ? reject(error) : done()));
    }
  }
  if (mode !== '--web') {
    const main = resolve(output, 'electron-entry.js');
    await writeFile(main, `
import { app, BrowserWindow, protocol, session } from 'electron';
import { registerAppSchemes, registerRendererProtocol } from ${JSON.stringify(resolve(repository, 'apps/desktop/src/main/app/protocol.ts'))};
app.setPath('userData', ${JSON.stringify(resolve(output, 'electron-user-data'))});
registerAppSchemes();
app.whenReady().then(async () => {
  globalThis.documentPreviewNetwork = { requests: [], external: [] };
  const handle = protocol.handle.bind(protocol);
  protocol.handle = (scheme, handler) => handle(scheme, (request) => {
    globalThis.documentPreviewNetwork.requests.push(request.url);
    return handler(request);
  });
  registerRendererProtocol(() => ${JSON.stringify(dist)});
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    globalThis.documentPreviewNetwork.requests.push(details.url);
    const allowed = details.url.startsWith('app://renderer/') || details.url.startsWith('blob:') || details.url.startsWith('data:') || details.url === 'about:blank';
    if (!allowed) globalThis.documentPreviewNetwork.external.push(details.url);
    callback({ cancel: !allowed });
  });
  const window = new BrowserWindow({ show: false, width: 1440, height: 1000, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  await window.loadURL('about:blank');
});
`);
    const electronDist = resolve(output, 'electron');
    await build({ configFile: false, root: output, logLevel: 'warn', ssr: { noExternal: true }, build: { ssr: main, target: 'node24', outDir: electronDist, rollupOptions: { external: ['electron'], output: { entryFileNames: 'main.mjs' } } } });
    const app = await electron.launch({ args: [resolve(electronDist, 'main.mjs')], timeout: 30_000, env: { ...process.env, KIMI_CODE_HOME: resolve(output, 'kimi-home') } });
    try {
      await verifyContext(app.context(), await app.firstWindow({ timeout: 30_000 }), 'app://renderer/', 'electron', () => app.evaluate(() => globalThis.documentPreviewNetwork));
      console.log('Electron document preview passed');
    } finally {
      await app.close();
    }
  }
} finally {
  const after = Object.fromEntries(await Promise.all(names.map(async (name) => [
    name, createHash('sha256').update(await readFile(resolve(fixtures, name))).digest('hex'),
  ])));
  assert.deepEqual(after, hashes, 'Preview must not modify fixture bytes');
  await writeFile(resolve(output, 'fixture-hashes.json'), JSON.stringify(after, null, 2));
}
