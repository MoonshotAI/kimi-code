import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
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
  overlayRemoveCountAfterDestroy: number;
  counts: {
    totalCells: number;
    byWindowEnv: Record<string, number>;
    byPageMode: Record<string, number>;
    byControlState: Record<string, number>;
    byOcclusionState: Record<string, number>;
    byMenuSurface: Record<string, number>;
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

function startTestServer(): Promise<{ server: Server; origin: string }> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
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
        res.end('<!doctype html><html><head><title>Host</title></head><body><main>Host</main></body></html>');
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
  const entries: Array<{ name: string; file: string; preload: boolean }> = [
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
  ];

  for (const spec of entries) {
    await build({
      config: false,
      cwd: desktopDir,
      logLevel: 'silent',
      entry: { [spec.name]: spec.file },
      format: ['cjs'],
      platform: 'node',
      target: 'node20',
      outDir,
      clean: false,
      dts: false,
      minify: false,
      fixedExtension: true,
      outputOptions: { codeSplitting: false },
      plugins: [rawMod.rawTextPlugin(), ...(spec.preload ? [aotMod.browserAotPlugin()] : [])],
      alias: aliasMod.esmEntryAlias,
      define: {
        __KIMI_CORE_VERSION__: JSON.stringify('0.0.0-test'),
        __KIMI_HOST_COMPAT__: JSON.stringify(1),
      },
      deps: {
        alwaysBundle: [/^(?!electron$|node-pty$|electron-updater$|canvas$|bufferutil$|utf-8-validate$)/],
        neverBundle: nativeExternals,
        onlyBundle: false,
      },
    });
  }
}

describe('WebContentsView Cartesian-product stacking E2E on stock Electron', () => {
  it.runIf(canShowWindows)(
    'preserves C++ contentView z-order, background residency, hit-testing, and zero overlay detach thrash across all 396 environment × menu combinations',
    async () => {
      const outDir = await mkdtemp(join(tmpdir(), 'kimi-view-stack-bundles-'));
      const { server, origin } = await startTestServer();
      try {
        await buildStackBundles(outDir);
        const electronBinary = createRequire(import.meta.url)('electron') as string;
        const harness = join(outDir, 'harness.cjs');
        const { stdout } = await execFileAsync(electronBinary, [harness, outDir, origin], {
          timeout: 180_000,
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
        expect(report.counts.totalCells).toBe(396);
        expect(report.counts.byWindowEnv).toEqual({
          'normal-zoom-100': 132,
          'zoomed-125': 132,
          'lent-capture-restored': 132,
        });
        expect(report.counts.byPageMode).toEqual({
          'parked-unseen': 132,
          'single-desktop-page': 132,
          'multi-tab-device-emulation': 132,
        });
        expect(report.counts.byControlState).toEqual({
          'control-idle': 198,
          'control-running': 198,
        });
        expect(report.counts.byOcclusionState).toEqual({
          'host-unoccluded': 198,
          'host-occluded': 198,
        });
        expect(report.counts.byMenuSurface).toEqual({
          none: 36,
          'toolbar-zoom-menu': 36,
          'address-suggestions-menu': 36,
          'site-permissions-choices-menu': 36,
          'device-toolbar-flip-menu': 36,
          'panel-tab-and-downloads-menu': 36,
          'composer-model-select-menu': 36,
          'anchored-popover-dialog': 36,
          'anchored-annotation-dialog': 36,
          'viewport-bounded-modal-dialog': 36,
          'full-window-global-confirm-dialog': 36,
        });
        expect(report.counts.actionRoundTrips).toBe(144);
        expect(report.counts.preserveFocusChecks).toBe(36);
        expect(report.counts.flippedPlacements).toBe(36);
        expect(report.counts.modelFlyoutLayouts).toBe(36);
      } finally {
        await closeServer(server);
        await rm(outDir, { recursive: true, force: true });
      }
    },
    240_000,
  );
});
