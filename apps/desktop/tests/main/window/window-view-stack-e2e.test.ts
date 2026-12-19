import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { build, type UserConfig } from 'tsdown';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const canShowWindows = process.platform !== 'linux' || Boolean(process.env['DISPLAY']);

interface StackMatrixReport {
  ok: boolean;
  harnessElapsedMs: number;
  overlayRemoveCountAfterDestroy: number;
  counts: {
    totalCells: number;
    byWindowEnv: Record<string, number>;
    byPageMode: Record<string, number>;
    byControlState: Record<string, number>;
    byHostSurface: Record<string, number>;
    byMenuSurface: Record<string, number>;
    submenuCollapseReopenChecks: number;
    seeThroughMaskEscapeChecks: number;
    externalMenuNonOcclusionChecks: number;
    actionRoundTrips: number;
    preserveFocusChecks: number;
    flippedPlacements: number;
    modelFlyoutLayouts: number;
  };
}

const OVERLAY_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Overlay</title></head><body><script>
window.kimiBrowserOverlay.onConfig((cfg) => {
  let width = 260;
  let height = 220;
  if (cfg.kind === 'menu') {
    if (cfg.modelMenu) {
      width = 240;
      height = 320;
    } else {
      width = cfg.width || 240;
      height = cfg.items.length <= 1 ? 96 : 220;
    }
  } else {
    width = 380;
    height = 240;
  }
  window.kimiBrowserOverlay.rendered({ requestId: cfg.requestId, width, height });
});
window.kimiBrowserOverlay.onHide(({ requestId }) => {
  window.kimiBrowserOverlay.hidden({ requestId });
});
window.kimiBrowserOverlay.ready();
</script></body></html>`;

const CONTROL_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Control</title></head><body><script>
window.kimiBrowserControl.ready();
</script></body></html>`;

async function extractSeeThroughCss(): Promise<string> {
  const stylePath = fileURLToPath(new URL('../../../src/renderer/style.css', import.meta.url));
  const fullCss = await readFile(stylePath, 'utf8');
  const start = fullCss.indexOf('html.browser-see-through,');
  const end = fullCss.indexOf('}', fullCss.indexOf('mask-composite: exclude;', start));
  if (start === -1 || end === -1) {
    throw new Error('Could not locate html.browser-see-through rules in src/renderer/style.css');
  }
  return fullCss.slice(start, end + 1);
}

function startTestServer(hostCss: string, hostBundlePath: string): Promise<{ server: Server; origin: string }> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (pathname === '/host-app.js') {
        void readFile(hostBundlePath, 'utf8').then(
          (js) => {
            res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
            res.end(js);
          },
          (error: unknown) => {
            res.writeHead(500);
            res.end(String(error));
          },
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      if (pathname === '/browser-overlay.html') {
        res.end(OVERLAY_HTML);
        return;
      }
      if (pathname === '/browser-control.html') {
        res.end(CONTROL_HTML);
        return;
      }
      if (pathname === '/host.html') {
        res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Host</title><style>
html, body { margin: 0; width: 100%; height: 100%; }
#app { position: fixed; inset: 0; background: var(--color-bg, #f5f5f5); }
${hostCss}
</style></head><body><div id="app"><main>Chat Stream</main></div><script src="/host-app.js"></script></body></html>`);
        return;
      }
      if (pathname === '/page-unseen') {
        res.end('<!doctype html><html><head><title>Unseen Page</title></head><body><h1>Unseen</h1></body></html>');
        return;
      }
      if (pathname === '/page-bg') {
        res.end('<!doctype html><html><head><title>Background Page</title></head><body><h1>Background</h1></body></html>');
        return;
      }
      res.end('<!doctype html><html><head><title>Foreground Page</title></head><body><button>Submit</button></body></html>');
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolve({ server, origin: `http://127.0.0.1:${address.port}/` });
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

type PluginItem = NonNullable<UserConfig['plugins']>;

async function buildStackBundles(outDir: string): Promise<void> {
  const desktopDir = fileURLToPath(new URL('../../..', import.meta.url));
  const aliasMod = (await import(
    pathToFileURL(fileURLToPath(new URL('../../../../../build/esm-entry-alias.mjs', import.meta.url))).href
  )) as { esmEntryAlias: Record<string, string> };
  const aotMod = (await import(
    pathToFileURL(fileURLToPath(new URL('../../../scripts/browser-aot-plugin.mjs', import.meta.url))).href
  )) as { browserAotPlugin: () => PluginItem };
  const rawMod = (await import(
    pathToFileURL(fileURLToPath(new URL('../../../scripts/raw-text-plugin.mjs', import.meta.url))).href
  )) as { rawTextPlugin: () => PluginItem };

  const nativeExternals = ['electron', 'node-pty', 'electron-updater', 'canvas', 'bufferutil', 'utf-8-validate'];
  const entries: Array<{ name: string; file: string; preload: boolean; browserIife?: boolean }> = [
    {
      name: 'harness',
      file: fileURLToPath(new URL('../fixtures/window-view-stack-e2e-harness.ts', import.meta.url)),
      preload: false,
    },
    {
      name: 'preload',
      file: fileURLToPath(new URL('../fixtures/window-view-stack-e2e-host-preload.ts', import.meta.url)),
      preload: true,
    },
    {
      name: 'browser-overlay-preload',
      file: fileURLToPath(new URL('../fixtures/window-view-stack-e2e-overlay-preload.ts', import.meta.url)),
      preload: true,
    },
    {
      name: 'browser-control-preload',
      file: fileURLToPath(new URL('../fixtures/window-view-stack-e2e-control-preload.ts', import.meta.url)),
      preload: true,
    },
    {
      name: 'host-app',
      file: fileURLToPath(new URL('../fixtures/window-view-stack-e2e-host-app.ts', import.meta.url)),
      preload: false,
      browserIife: true,
    },
  ];

  for (const spec of entries) {
    await build({
      config: false,
      cwd: desktopDir,
      logLevel: 'silent',
      entry: { [spec.name]: spec.file },
      format: [spec.browserIife ? 'iife' : 'cjs'],
      platform: spec.browserIife ? 'browser' : 'node',
      target: spec.browserIife ? 'es2022' : 'node20',
      outDir,
      clean: false,
      dts: false,
      minify: false,
      fixedExtension: !spec.browserIife,
      outputOptions: { codeSplitting: false },
      plugins: [rawMod.rawTextPlugin(), ...(spec.preload ? [aotMod.browserAotPlugin()] : [])],
      alias: aliasMod.esmEntryAlias,
      define: {
        __KIMI_CORE_VERSION__: JSON.stringify('0.0.0-test'),
        __KIMI_HOST_COMPAT__: JSON.stringify(1),
        __VUE_OPTIONS_API__: JSON.stringify(true),
        __VUE_PROD_DEVTOOLS__: JSON.stringify(false),
        __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: JSON.stringify(false),
      },
      deps: {
        alwaysBundle: [/^(?!electron$|node-pty$|electron-updater$|canvas$|bufferutil$|utf-8-validate$)/],
        neverBundle: spec.browserIife ? [] : nativeExternals,
        onlyBundle: false,
      },
    });
  }
}

describe('WebContentsView full-pipeline Cartesian-product stacking E2E on stock Electron', () => {
  it.runIf(canShowWindows)(
    'verifies C++ contentView z-order, reactive host DOM menus & 2nd-level submenus over see-through browser holes, and native overlay menus/dialogs across all 1,848 combinations',
    async () => {
      const outDir = await mkdtemp(join(tmpdir(), 'kimi-view-stack-bundles-'));
      const hostCss = await extractSeeThroughCss();
      await buildStackBundles(outDir);
      const hostBundleCandidateIife = join(outDir, 'host-app.iife.js');
      const hostBundleCandidateJs = join(outDir, 'host-app.js');
      const hostBundlePath = await readFile(hostBundleCandidateIife, 'utf8').then(
        () => hostBundleCandidateIife,
        () => hostBundleCandidateJs,
      );
      const { server, origin } = await startTestServer(hostCss, hostBundlePath);
      try {
        const electronBinary = createRequire(import.meta.url)('electron') as string;
        const harness = join(outDir, 'harness.cjs');
        const { stdout } = await execFileAsync(electronBinary, [harness, outDir, origin], {
          timeout: 240_000,
          windowsHide: true,
          env: {
            ...process.env,
            ELECTRON_RUN_AS_NODE: undefined,
            KIMI_RENDERER_DEV_URL: origin,
          },
        });
        const report = JSON.parse(stdout.trim().split('\n').at(-1)!) as StackMatrixReport;

        expect(report.ok).toBe(true);
        expect(report.overlayRemoveCountAfterDestroy).toBe(1);
        expect(report.counts.totalCells).toBe(1848);
        expect(report.counts.byWindowEnv).toEqual({
          'normal-zoom-100': 462,
          'zoomed-125': 462,
          'narrow-chat-wide-browser': 462,
          'lent-capture-restored': 462,
        });
        expect(report.counts.byPageMode).toEqual({
          'parked-unseen': 616,
          'single-desktop-page': 616,
          'multi-tab-device-emulation': 616,
        });
        expect(report.counts.byControlState).toEqual({
          'control-idle': 924,
          'control-running': 924,
        });
        expect(report.counts.byHostSurface).toEqual({
          'host-clean': 264,
          'host-table-context-parent': 264,
          'host-table-context-submenu': 264,
          'host-file-context-flipped-submenu': 264,
          'host-teleport-popover-select': 264,
          'host-modal-dialog': 264,
          'host-modal-with-nested-flyout': 264,
        });
        expect(report.counts.byMenuSurface).toEqual({
          none: 168,
          'toolbar-zoom-menu': 168,
          'address-suggestions-menu': 168,
          'site-permissions-choices-menu': 168,
          'device-toolbar-flip-menu': 168,
          'panel-tab-and-downloads-menu': 168,
          'composer-model-select-menu': 168,
          'anchored-popover-dialog': 168,
          'anchored-annotation-dialog': 168,
          'viewport-bounded-modal-dialog': 168,
          'full-window-global-confirm-dialog': 168,
        });
        expect(report.counts.submenuCollapseReopenChecks).toBe(72);
        expect(report.counts.seeThroughMaskEscapeChecks).toBe(216);
        expect(report.counts.externalMenuNonOcclusionChecks).toBe(144);
        expect(report.counts.actionRoundTrips).toBe(96);
        expect(report.counts.preserveFocusChecks).toBe(168);
        expect(report.counts.flippedPlacements).toBe(168);
        expect(report.counts.modelFlyoutLayouts).toBe(168);
      } finally {
        await closeServer(server);
        await rm(outDir, { recursive: true, force: true });
      }
    },
    300_000,
  );
});
