import { existsSync } from 'node:fs';
import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { scheduler } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import {
  createGitRepository,
  kimiCliEnv,
  NETWORK_GUARD_PRELOAD,
  networkGuardEnv,
  readNetworkViolations,
  TIMEOUTS,
  until,
} from '@moonshot-ai/testkit/fixtures';
import { agent, edit, read, say } from '@moonshot-ai/testkit/model';
import {
  _electron,
  chromium,
  webkit,
  type CDPSession,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { PNG } from 'pngjs';
import { expect, it } from 'vitest';

import { offlineStubs } from '../../../../../tests/e2e/surfaces/offline';
import { input, waitForFeedback } from './browser';
import { appendTurn, current, seed, withSession, type Session } from './fixture';

type ChaosSurface = 'desktop' | 'web' | 'webkit';

const SURFACE: ChaosSurface =
  process.env['PERF_SURFACE'] === 'desktop'
    ? 'desktop'
    : process.env['PERF_SURFACE'] === 'webkit'
      ? 'webkit'
      : 'web';

const OUT_DIR = process.env['CHAOS_ARTIFACTS_DIR'] ?? process.env['PERF_SAMPLES_DIR'];
const OFFLINE_FLAG = '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost';
const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../../../../..');

interface ChaosErrorTracker {
  readonly pageErrors: string[];
  readonly consoleErrors: string[];
  readonly failedRequests: string[];
  readonly preConnectAuth401s: string[];
  readonly webkitViewportWarnings: string[];
  readonly workers: string[];
  connected: boolean;
  allowIntentionalDiff500: boolean;
  assertClean(phase: string): void;
  snapshot(): {
    pageErrors: string[];
    consoleErrors: string[];
    failedRequests: string[];
    preConnectAuth401s: string[];
    webkitViewportWarnings: string[];
    workers: string[];
  };
}

interface ChaosRendererContext {
  readonly page: Page;
  readonly surface: ChaosSurface;
  readonly errors: ChaosErrorTracker;
  readonly mod: 'Control' | 'Meta';
  readonly app?: ElectronApplication;
  readonly cdp?: CDPSession;
  resizeViewport(width: number, height: number): Promise<void>;
  readClipboardText(): Promise<{ osText: string | null; setDataText: string | null; setDataCount: number }>;
  resetCopySpy(): Promise<void>;
  blobStats(): Promise<{
    created: number;
    revoked: number;
    activeCount: number;
    active: Array<{ url: string; type: string; size: number; stack: string }>;
  }>;
  collectHeapAndDom(): Promise<{ heapUsedMiB: number | null; domNodes: number; activeBlobUrls: number }>;
}

async function saveReport(name: string, payload: unknown): Promise<void> {
  if (!OUT_DIR) return;
  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(join(OUT_DIR, `${SURFACE}-${name}.json`), JSON.stringify(payload, null, 2));
}

const INIT_INSTRUMENTATION_SCRIPT = `
(() => {
  if (window.__chaosInstrumented) return;
  window.__chaosInstrumented = true;

  const active = new Map();
  const state = { created: 0, revoked: 0, active };
  const origCreate = URL.createObjectURL.bind(URL);
  const origRevoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = function(obj) {
    const url = origCreate(obj);
    state.created += 1;
    const type = obj && typeof obj === 'object' && 'type' in obj ? String(obj.type || '') : '';
    const size = obj && typeof obj === 'object' && 'size' in obj ? Number(obj.size || 0) : 0;
    const stack = (new Error().stack || '').split('\\n').slice(1, 6).join(' | ');
    active.set(url, { url, type, size, stack });
    return url;
  };
  URL.revokeObjectURL = function(url) {
    if (active.has(url)) {
      active.delete(url);
      state.revoked += 1;
    }
    return origRevoke(url);
  };
  window.__chaosBlobs = state;

  const copySpy = { count: 0, lastText: null };
  const origSetData = DataTransfer.prototype.setData;
  DataTransfer.prototype.setData = function(format, data) {
    if (format === 'text/plain') {
      copySpy.count += 1;
      copySpy.lastText = String(data);
    }
    return origSetData.call(this, format, data);
  };
  window.__chaosCopySpy = copySpy;
})();
`;

function createErrorTracker(page: Page, serverOrigin: string, initialConnected: boolean): ChaosErrorTracker {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const failedRequests: string[] = [];
  const preConnectAuth401s: string[] = [];
  const webkitViewportWarnings: string[] = [];
  const workers: string[] = [];
  const tracker: ChaosErrorTracker = {
    pageErrors,
    consoleErrors,
    failedRequests,
    preConnectAuth401s,
    webkitViewportWarnings,
    workers,
    connected: initialConnected,
    allowIntentionalDiff500: false,
    assertClean(phase: string) {
      const problems: string[] = [];
      if (pageErrors.length > 0) problems.push(`pageErrors=${JSON.stringify(pageErrors)}`);
      if (consoleErrors.length > 0) problems.push(`consoleErrors=${JSON.stringify(consoleErrors)}`);
      if (failedRequests.length > 0) problems.push(`failedRequests=${JSON.stringify(failedRequests)}`);
      if (problems.length > 0) {
        throw new Error(`[${SURFACE}] Chaos error trap triggered at "${phase}": ${problems.join('; ')}`);
      }
    },
    snapshot() {
      return {
        pageErrors: [...pageErrors],
        consoleErrors: [...consoleErrors],
        failedRequests: [...failedRequests],
        preConnectAuth401s: [...preConnectAuth401s],
        webkitViewportWarnings: [...webkitViewportWarnings],
        workers: [...workers],
      };
    },
  };

  page.on('pageerror', (err) => {
    pageErrors.push(`${err.name}: ${err.message}`);
  });
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (!tracker.connected && /status of 401 \(Unauthorized\)/i.test(text)) {
      preConnectAuth401s.push(text);
      return;
    }
    if (SURFACE === 'webkit' && /Viewport argument key "interactive-widget" not recognized/i.test(text)) {
      webkitViewportWarnings.push(text);
      return;
    }
    if (tracker.allowIntentionalDiff500 && (/fs:diff|500|Internal Server Error/i.test(text))) {
      return;
    }
    consoleErrors.push(text);
  });
  page.on('requestfailed', (req) => {
    const url = req.url();
    const errText = req.failure()?.errorText ?? 'unknown';
    if (tracker.allowIntentionalDiff500 && url.includes('/fs:diff')) return;
    const isBlob = url.startsWith('blob:');
    const isSameOrigin = url.startsWith(serverOrigin) || url.startsWith('app://');
    if (isBlob || isSameOrigin) {
      if (!isBlob && (errText === 'net::ERR_ABORTED' || errText === 'Load request cancelled')) return;
      failedRequests.push(`${req.method()} ${url} -> ${errText}`);
    }
  });
  page.on('worker', (w) => {
    workers.push(w.url());
  });
  return tracker;
}

async function withChaosRenderer<T>(
  session: Session,
  run: (ctx: ChaosRendererContext) => Promise<T>,
): Promise<T> {
  const buildCtx = async (page: Page, errors: ChaosErrorTracker, app?: ElectronApplication): Promise<ChaosRendererContext> => {
    await page.evaluate(INIT_INSTRUMENTATION_SCRIPT);
    const mod = await page.evaluate(() => (/Mac|iPhone|iPad|iPod/i.test(navigator.platform) ? 'Meta' : 'Control'));
    let cdp: CDPSession | undefined;
    if (SURFACE !== 'webkit') {
      cdp = await page.context().newCDPSession(page);
    }
    return {
      page,
      surface: SURFACE,
      errors,
      mod,
      app,
      cdp,
      async resizeViewport(width: number, height: number) {
        if (app) {
          await app.evaluate(
            ({ BrowserWindow }, dims) => {
              const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
              win?.setContentSize(dims.width, dims.height);
            },
            { width, height },
          );
          await page.setViewportSize({ width, height });
        } else {
          await page.setViewportSize({ width, height });
        }
        await page.waitForFunction(
          (w) => Math.abs(window.innerWidth - w) <= 40,
          width,
          { timeout: 10_000 },
        ).catch(() => {});
        await scheduler.wait(350);
      },
      async resetCopySpy() {
        await page.evaluate(() => {
          const spy = (window as unknown as { __chaosCopySpy?: { count: number; lastText: string | null } }).__chaosCopySpy;
          if (spy) {
            spy.count = 0;
            spy.lastText = null;
          }
        });
        if (app) {
          await app.evaluate(({ clipboard }) => clipboard.writeText('__CHAOS_CLIP_SENTINEL__'));
        } else if (SURFACE === 'web') {
          await page.evaluate(() => navigator.clipboard.writeText('__CHAOS_CLIP_SENTINEL__').catch(() => {}));
        }
      },
      async readClipboardText() {
        const spy = await page.evaluate(() => {
          const s = (window as unknown as { __chaosCopySpy?: { count: number; lastText: string | null } }).__chaosCopySpy;
          return { setDataCount: s?.count ?? 0, setDataText: s?.lastText ?? null };
        });
        let osText: string | null = null;
        if (app) {
          osText = await app.evaluate(({ clipboard }) => clipboard.readText());
        } else if (SURFACE === 'web') {
          osText = await page.evaluate(() => navigator.clipboard.readText().catch(() => null));
        }
        return { osText, ...spy };
      },
      async blobStats() {
        return page.evaluate(() => {
          const st = (
            window as unknown as {
              __chaosBlobs?: {
                created: number;
                revoked: number;
                active: Map<string, { url: string; type: string; size: number; stack: string }>;
              };
            }
          ).__chaosBlobs;
          if (!st) return { created: 0, revoked: 0, activeCount: 0, active: [] };
          return {
            created: st.created,
            revoked: st.revoked,
            activeCount: st.active.size,
            active: Array.from(st.active.values()),
          };
        });
      },
      async collectHeapAndDom() {
        let heapUsedMiB: number | null = null;
        if (cdp) {
          await cdp.send('HeapProfiler.enable').catch(() => {});
          await cdp.send('HeapProfiler.collectGarbage').catch(() => {});
          await scheduler.wait(120);
          await cdp.send('HeapProfiler.collectGarbage').catch(() => {});
          await scheduler.wait(80);
          const usage = (await cdp.send('Runtime.getHeapUsage').catch(() => null)) as { usedSize: number } | null;
          if (usage && Number.isFinite(usage.usedSize)) {
            heapUsedMiB = Math.round((usage.usedSize / (1024 * 1024)) * 100) / 100;
          }
        }
        const domNodes = await page.evaluate(() => document.querySelectorAll('*').length);
        const blobs = await page.evaluate(() => {
          const st = (window as unknown as { __chaosBlobs?: { active: Map<string, unknown> } }).__chaosBlobs;
          return st ? st.active.size : 0;
        });
        return { heapUsedMiB, domNodes, activeBlobUrls: blobs };
      },
    };
  };

  const finishBoot = async (page: Page) => {
    page.setDefaultTimeout(TIMEOUTS.server);
    const skip = page.getByRole('button', { name: 'Skip', exact: true });
    await waitForFeedback(skip);
    await skip.click();
    await waitForFeedback(skip, 'hidden');
    await waitForFeedback(input(page));
    await page.bringToFront();
    await page.waitForFunction(() => document.visibilityState === 'visible');
  };

  if (SURFACE === 'desktop') {
    const { server, home, entry } = session;
    const root = resolve(entry, '../../../desktop');
    const log = join(home.root, 'desktop-network.log');
    const desktopHome = join(home.root, 'desktop-home');
    await mkdir(desktopHome, { recursive: true });
    await mkdir(join(home.home, 'Downloads'), { recursive: true });
    const app = await _electron.launch({
      args: [
        '-r',
        fileURLToPath(NETWORK_GUARD_PRELOAD),
        '--disable-gpu',
        root,
        `--user-data-dir=${join(home.root, 'profile')}`,
        '--lang=en-US',
        `--workspace=${home.workspace}`,
        OFFLINE_FLAG,
      ],
      cwd: home.workspace,
      env: {
        ...kimiCliEnv(home, {
          KIMI_SERVER_URL: server.origin,
          KIMI_CODE_HOME: desktopHome,
          KIMI_DESKTOP_E2E: '1',
          KIMI_DESKTOP_NO_SHELL_ENV: '1',
          ELECTRON_RUN_AS_NODE: undefined,
          LANG: 'en_US.UTF-8',
        }),
        ...networkGuardEnv(log, offlineStubs()),
      },
      timeout: TIMEOUTS.server,
    });
    try {
      const page = await until(
        'the desktop workspace',
        () =>
          app
            .windows()
            .find(
              (window) =>
                window.url().startsWith('app://renderer/') &&
                !/^app:\/\/renderer\/(browser-|screenshot|pin|capture-host)/.test(window.url()),
            ),
        { timeoutMs: TIMEOUTS.server },
      );
      const errors = createErrorTracker(page, server.origin, false);
      await page.waitForLoadState('domcontentloaded');
      await page.evaluate(INIT_INSTRUMENTATION_SCRIPT);
      const dialog = page.getByRole('dialog', { name: 'Server token required' });
      await waitForFeedback(dialog);
      await dialog.getByPlaceholder('Token').fill(server.token);
      await dialog.getByRole('button', { name: 'Connect' }).click();
      await waitForFeedback(dialog, 'hidden');
      await finishBoot(page);
      errors.connected = true;
      await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
        win?.setContentSize(1400, 1000);
      });
      await scheduler.wait(250);
      const ctx = await buildCtx(page, errors, app);
      try {
        const result = await run(ctx);
        errors.assertClean('end-of-test');
        return result;
      } finally {
        await ctx.cdp?.detach().catch(() => {});
      }
    } finally {
      await app.close();
      expect(await readNetworkViolations(log)).toEqual([]);
    }
  }

  const { server } = session;
  const browser =
    SURFACE === 'webkit'
      ? await webkit.launch()
      : await chromium.launch({ args: [OFFLINE_FLAG, '--proxy-server=direct://'] });
  try {
    const context = await browser.newContext({
      viewport: { width: 1400, height: 1000 },
      locale: 'en-US',
    });
    if (SURFACE === 'web') {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
    }
    await context.addInitScript(INIT_INSTRUMENTATION_SCRIPT);
    const page = await context.newPage();
    const errors = createErrorTracker(page, server.origin, true);
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      return url.origin === server.origin || ['blob:', 'data:'].includes(url.protocol)
        ? route.continue()
        : route.abort();
    });
    await page.goto(`${server.origin}/#token=${server.token}`);
    await finishBoot(page);
    const ctx = await buildCtx(page, errors);
    try {
      const result = await run(ctx);
      errors.assertClean('end-of-test');
      return result;
    } finally {
      await ctx.cdp?.detach().catch(() => {});
    }
  } finally {
    await browser.close();
  }
}

function makeStandardTs(modIdx: number, lines: number, variant: 'before' | 'after'): string {
  const out: string[] = [
    `// Standard module ${modIdx} (${variant})`,
    `export interface ModConfig${modIdx} { retries: number; tag: string; }`,
  ];
  for (let i = 1; i <= lines; i++) {
    const edited = variant === 'after' && i % 15 === 0;
    out.push(
      `export function runMod${modIdx}_${i}(x: number, cfg: ModConfig${modIdx}): string { return \`\${cfg.tag}:${edited ? 'AFTER' : 'BEFORE'}:\${x + ${i}}\`; }`,
    );
  }
  return `${out.join('\n')}\n`;
}

function makeShortLineTs(variant: 'before' | 'after'): string {
  const out: string[] = ['// Short lines only'];
  for (let i = 1; i <= 40; i++) {
    const val = variant === 'after' && i % 5 === 0 ? i * 2 : i;
    out.push(`export const s_${i} = ${val};`);
  }
  return `${out.join('\n')}\n`;
}

function makeSingleHunkTs(lines: number, variant: 'before' | 'after'): string {
  const out: string[] = [];
  for (let i = 1; i <= lines; i++) {
    out.push(
      `export const hunkRow_${String(i).padStart(4, '0')} = "${variant === 'after' ? 'UPDATED' : 'INITIAL'}_VALUE_${String(i).padStart(4, '0')}";`,
    );
  }
  return `${out.join('\n')}\n`;
}

function makeMegaMixedTs(variant: 'before' | 'after'): string {
  const longPad = 'A'.repeat(230);
  const out: string[] = [];
  for (let i = 1; i <= 1500; i++) {
    const edited = variant === 'after' && i % 120 >= 20 && i % 120 <= 24;
    if (i % 50 === 0) {
      out.push(
        `export const wrapped_${String(i).padStart(4, '0')} = "${edited ? 'NEW' : 'OLD'}_${longPad}_中文标点，测试！🚀🔥🧪👨‍👩‍👧‍👦";`,
      );
    } else if (i % 10 === 0) {
      out.push(
        `// 中文注释第 ${i} 行：标点测试。，！？ Emoji 🚀🧪 (${edited ? '修改后' : '修改前'})`,
      );
    } else {
      out.push(
        `export function megaFn_${String(i).padStart(4, '0')}(n: number): string { return "${edited ? 'MOD' : 'BASE'}_" + (n + ${i}); }`,
      );
    }
  }
  return `${out.join('\r\n')}\r\n`;
}

function makeSolidUncompressedPng(width: number, height: number, rgb: readonly [number, number, number]): Buffer {
  const png = new PNG({ width, height });
  const [r, g, b] = rgb;
  const data = png.data;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return PNG.sync.write(png, { colorType: 2, deflateLevel: 0, filterType: 0 });
}

async function inspectDistShikiAssets(distDir: string) {
  if (!existsSync(distDir)) {
    return { exists: false, totalFiles: 0, shikiAssets: [] as Array<{ file: string; bytes: number }>, workerAssets: [] as Array<{ file: string; bytes: number }> };
  }
  const allEntries = await readdir(distDir, { recursive: true });
  const shikiAssets: Array<{ file: string; bytes: number }> = [];
  const workerAssets: Array<{ file: string; bytes: number }> = [];
  let totalFiles = 0;
  for (const rel of allEntries) {
    const full = join(distDir, rel);
    const info = await stat(full);
    if (!info.isFile()) continue;
    totalFiles += 1;
    const normalized = rel.replace(/\\/g, '/');
    if (/shiki/i.test(normalized)) shikiAssets.push({ file: normalized, bytes: info.size });
    if (/worker/i.test(normalized)) workerAssets.push({ file: normalized, bytes: info.size });
  }
  shikiAssets.sort((a, b) => b.bytes - a.bytes);
  workerAssets.sort((a, b) => b.bytes - a.bytes);
  return { exists: true, totalFiles, shikiAssets, workerAssets };
}

it('Chaos Suite 1: ChangesPanel, FilePreview, TurnDiffPanel, WAAPI race, selection/copy, split resize, and Shiki worker', async () => {
  const desktopDist = await inspectDistShikiAssets(join(REPO_ROOT, 'apps/desktop/desktop-dist'));
  const webDist = await inspectDistShikiAssets(join(REPO_ROOT, 'apps/kimi-code/web-dist'));

  expect(desktopDist.exists, 'desktop-dist must exist').toBe(true);
  expect(webDist.exists, 'web-dist must exist').toBe(true);
  expect(
    desktopDist.workerAssets.some((a) => /shikiHighlight\.worker/i.test(a.file)),
    `desktop-dist must include shikiHighlight worker asset (found: ${JSON.stringify(desktopDist.workerAssets)})`,
  ).toBe(true);
  expect(
    webDist.workerAssets.some((a) => /shikiHighlight\.worker/i.test(a.file)),
    `web-dist must include shikiHighlight worker asset (found: ${JSON.stringify(webDist.workerAssets)})`,
  ).toBe(true);

  await withSession(current, async (session) => {
    const baseFiles: Record<string, string | Buffer> = {};
    for (let i = 1; i <= 11; i++) {
      baseFiles[`src/mod-${String(i).padStart(2, '0')}.ts`] = makeStandardTs(i, 120, 'before');
    }
    baseFiles['src/short-lines.ts'] = makeShortLineTs('before');
    baseFiles['src/long-single-hunk.ts'] = makeSingleHunkTs(450, 'before');
    baseFiles['src/mega-mixed.ts'] = makeMegaMixedTs('before');
    baseFiles['src/binary-asset.bin'] = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x03, 0xff, 0xfe]);

    await createGitRepository(session.home.workspace, { files: baseFiles });

    for (let i = 2; i <= 11; i++) {
      await writeFile(join(session.home.workspace, `src/mod-${String(i).padStart(2, '0')}.ts`), makeStandardTs(i, 120, 'after'));
    }
    await writeFile(join(session.home.workspace, 'src/short-lines.ts'), makeShortLineTs('after'));
    await writeFile(join(session.home.workspace, 'src/long-single-hunk.ts'), makeSingleHunkTs(450, 'after'));
    const megaAfter = makeMegaMixedTs('after');
    await writeFile(join(session.home.workspace, 'src/mega-mixed.ts'), megaAfter);
    await writeFile(
      join(session.home.workspace, 'src/binary-asset.bin'),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x99, 0x88, 0x77, 0x66, 0x55, 0x44]),
    );
    await writeFile(join(session.home.workspace, 'src/untracked-extra.ts'), makeStandardTs(99, 130, 'after'));

    // Seed a real turn that uses edit tool so TurnFilesSummary -> TurnDiffPanel is testable too.
    const sid = (await session.server.createSession({ title: 'Chaos Suite 1' })).id;
    session.model.script(
      read('src/mod-01.ts'),
      edit({
        path: 'src/mod-01.ts',
        old_string: '// Standard module 1 (before)',
        new_string: '// Standard module 1 (edited-in-turn)',
      }),
      say('Updated src/mod-01.ts for review.'),
    );
    await session.server.prompt(sid, 'Edit src/mod-01.ts and summarize.');
    const end = await session.server.waitIdle(sid);
    expect(end.last_turn_outcome).toBe('completed');
    await session.server.restart();

    const report: Record<string, unknown> = {
      surface: SURFACE,
      dist: {
        desktopTotal: desktopDist.totalFiles,
        desktopShikiCount: desktopDist.shikiAssets.length,
        desktopWorkers: desktopDist.workerAssets.slice(0, 10),
        webTotal: webDist.totalFiles,
        webShikiCount: webDist.shikiAssets.length,
        webWorkers: webDist.workerAssets.slice(0, 10),
      },
    };

    await withChaosRenderer(session, async (ctx) => {
      const { page, errors, mod } = ctx;
      const copyReport: Record<string, unknown> = {};
      const suite1SoftFailures: string[] = [];
      const softCheck1 = (cond: boolean, msg: string) => {
        if (!cond) suite1SoftFailures.push(msg);
      };
      try {
      await page.locator(`[data-session-id="${sid}"] .t`).click();
      await page.getByText('Updated src/mod-01.ts for review.', { exact: true }).last().waitFor();
      await scheduler.wait(500);

      // Open Changes panel
      await input(page).click();
      await page.keyboard.press(`${mod}+Shift+G`);
      const panel = page.getByRole('complementary', { name: 'Detail panel' });
      await panel.locator('.cp-list').first().waitFor({ state: 'visible' });
      await panel.locator('.cfc[data-path]').first().waitFor({ state: 'visible' });
      await panel.locator('.cdl-row, .cdl-srow').first().waitFor({ state: 'visible' });
      await panel.locator('.cdl-code span[style*="color"]').first().waitFor({ state: 'visible' });
      await scheduler.wait(600);
      errors.assertClean('changes-open');

      // 1A: Verify non-default syntax highlight colors in ChangesPanel
      const changesColorStats = await panel.evaluate(() => {
        const defaultColor = getComputedStyle(document.querySelector('.cdl-code')!).color;
        const spans = Array.from(document.querySelectorAll<HTMLElement>('.cdl-code span[style*="color"]'));
        const distinctColors = new Set<string>();
        let nonDefault = 0;
        for (const s of spans) {
          const c = getComputedStyle(s).color;
          distinctColors.add(c);
          if (c !== defaultColor) nonDefault += 1;
        }
        return {
          cards: document.querySelectorAll('.cfc[data-path]').length,
          totalColoredSpans: spans.length,
          nonDefaultColoredSpans: nonDefault,
          distinctColors: Array.from(distinctColors).slice(0, 12),
        };
      });
      report['shikiChanges'] = changesColorStats;
      expect(changesColorStats.cards).toBeGreaterThanOrEqual(15);
      expect(changesColorStats.nonDefaultColoredSpans, 'ChangesPanel must render real non-default Shiki token colors').toBeGreaterThan(10);

      // 1B: WAAPI bodySlide race across 5 cards (collapse -> expand -> collapse -> expand with 30-120ms spacing)
      const targetPaths = await panel.evaluate(() => {
        const cards = Array.from(document.querySelectorAll<HTMLElement>('.cfc[data-path]'));
        return cards
          .map((c) => c.dataset.path!)
          .filter((p) => !p.endsWith('.bin'))
          .slice(0, 5);
      });
      expect(targetPaths.length).toBe(5);
      const delays = [35, 65, 95, 115, 50];
      // Ensure all 5 start expanded
      for (const path of targetPaths) {
        const card = panel.locator(`.cfc[data-path="${path}"]`);
        await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        const btn = card.locator('.cfc-tw');
        if ((await btn.getAttribute('aria-expanded')) !== 'true') {
          await btn.click({ force: true });
        }
      }
      await scheduler.wait(300);
      // 4 rapid toggles per card (collapse -> expand -> collapse -> expand -> final state: expanded)
      for (let round = 0; round < 4; round++) {
        for (let i = 0; i < targetPaths.length; i++) {
          const card = panel.locator(`.cfc[data-path="${targetPaths[i]}"]`);
          await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));
          await card.locator('.cfc-tw').click({ force: true });
          await scheduler.wait(delays[(i + round) % delays.length]!);
        }
      }
      await scheduler.wait(550);
      const waapiResults: Array<{ path: string; expanded: string | null; bodyHeight: number; rows: number; visibleRows: number; vspaceHeight: number }> = [];
      for (const path of targetPaths) {
        const card = panel.locator(`.cfc[data-path="${path}"]`);
        await card.scrollIntoViewIfNeeded();
        await scheduler.wait(150);
        const info = await card.evaluate((el) => {
          const btn = el.querySelector<HTMLElement>('.cfc-tw');
          const body = el.querySelector<HTMLElement>('.cfc-body');
          const rows = Array.from(el.querySelectorAll<HTMLElement>('.cdl-row, .cdl-srow'));
          const visibleRows = rows.filter((r) => r.getBoundingClientRect().height > 0).length;
          const vspaceHeight = Array.from(el.querySelectorAll<HTMLElement>('.cfc-vspace')).reduce(
            (sum, v) => sum + v.getBoundingClientRect().height,
            0,
          );
          return {
            expanded: btn?.getAttribute('aria-expanded') ?? null,
            bodyHeight: Math.round(body?.getBoundingClientRect().height ?? 0),
            rows: rows.length,
            visibleRows,
            vspaceHeight: Math.round(vspaceHeight),
          };
        });
        waapiResults.push({ path, ...info });
      }
      report['waapiRace'] = waapiResults;
      for (const r of waapiResults) {
        expect(r.expanded, `WAAPI race: ${r.path} should end expanded`).toBe('true');
        expect(r.bodyHeight, `WAAPI race: ${r.path} bodyHeight must be > 0`).toBeGreaterThan(0);
        expect(r.visibleRows, `WAAPI race: ${r.path} must have visible diff rows (zero blank vspace whiteout)`).toBeGreaterThan(0);
      }
      errors.assertClean('waapi-race');

      // 1C: Recursive stack-overflow attack: scrollTop > 500 + mutate git files on disk + Refresh
      await panel.locator('.cp-list').evaluate((el) => {
        el.scrollTop = 900;
      });
      await scheduler.wait(250);
      const scrollTopBeforeMutate = await panel.locator('.cp-list').evaluate((el) => el.scrollTop);
      expect(scrollTopBeforeMutate).toBeGreaterThan(500);
      await writeFile(join(session.home.workspace, 'src/mod-03.ts'), makeStandardTs(3, 180, 'after') + '// churn\n');
      await writeFile(join(session.home.workspace, 'src/churn-added.ts'), makeStandardTs(77, 90, 'after'));
      await unlink(join(session.home.workspace, 'src/untracked-extra.ts'));
      await panel.getByRole('button', { name: 'Refresh', exact: true }).click();
      await scheduler.wait(900);
      const afterChurnStats = await panel.locator('.cp-list').evaluate((el) => ({
        scrollTop: el.scrollTop,
        cards: el.querySelectorAll('.cfc[data-path]').length,
        visibleRows: Array.from(el.querySelectorAll<HTMLElement>('.cdl-row, .cdl-srow')).filter(
          (r) => r.getBoundingClientRect().height > 0,
        ).length,
      }));
      report['stackOverflowChurn'] = afterChurnStats;
      expect(afterChurnStats.visibleRows).toBeGreaterThan(0);
      errors.assertClean('recursive-stack-overflow-attack');

      // 1D: Real Selection & Copy accuracy attacks

      // 1D-1: ChangesPanel virtualized single-hunk selection (Click row -> Scroll -> Shift+Click row -> Ctrl+C)
      const singleHunkCard = panel.locator('.cfc[data-path="src/long-single-hunk.ts"]');
      await singleHunkCard.scrollIntoViewIfNeeded();
      await scheduler.wait(300);
      // Ensure expanded
      const shToggle = singleHunkCard.locator('.cfc-tw');
      if ((await shToggle.getAttribute('aria-expanded')) !== 'true') {
        await shToggle.click();
        await scheduler.wait(400);
      }
      await singleHunkCard.locator('.cdl-row').first().waitFor({ state: 'visible' });
      // Click on row index 4 (5th row)
      const rowStart = singleHunkCard.locator('.cdl-row[data-row-index="4"] .cdl-code');
      await rowStart.scrollIntoViewIfNeeded();
      await scheduler.wait(150);
      const startBox = await rowStart.boundingBox();
      expect(startBox).not.toBeNull();
      await page.mouse.click(startBox!.x + 10, startBox!.y + startBox!.height / 2);
      await scheduler.wait(150);
      // Scroll down 3200px so row 4 scrolls well out of the viewport (virtualized gap!)
      await panel.locator('.cp-list').evaluate((el) => {
        el.scrollTop += 3200;
      });
      await scheduler.wait(300);
      // Pick a currently mounted row near the bottom of the scrolled region
      const endTarget = await singleHunkCard.evaluate((card) => {
        const rows = Array.from(card.querySelectorAll<HTMLElement>('.cdl-row[data-row-index]'))
          .map((el) => ({ idx: Number(el.dataset.rowIndex), rect: el.getBoundingClientRect() }))
          .filter((r) => r.rect.top > 120 && r.rect.bottom < window.innerHeight - 60);
        const picked = rows[Math.min(rows.length - 1, Math.floor(rows.length / 2))];
        return {
          mountedCount: card.querySelectorAll('.cdl-row[data-row-index]').length,
          pickedIdx: picked?.idx ?? -1,
        };
      });
      expect(endTarget.pickedIdx, 'should find a mounted target row far below row 4').toBeGreaterThan(60);
      const rowEnd = singleHunkCard.locator(`.cdl-row[data-row-index="${endTarget.pickedIdx}"] .cdl-code`);
      const endBox = await rowEnd.boundingBox();
      expect(endBox).not.toBeNull();
      await ctx.resetCopySpy();
      await page.keyboard.down('Shift');
      await page.mouse.click(endBox!.x + endBox!.width - 6, endBox!.y + endBox!.height / 2);
      await page.keyboard.up('Shift');
      await scheduler.wait(150);
      await page.keyboard.press(`${mod}+c`);
      await scheduler.wait(150);
      const shCopy = await ctx.readClipboardText();
      const copiedShText = shCopy.setDataText ?? shCopy.osText ?? '';
      const copiedShLines = copiedShText.split('\n');
      const expectedShCount = endTarget.pickedIdx - 4 + 1;
      copyReport['changesVirtualizedShiftClick'] = {
        startIdx: 4,
        endIdx: endTarget.pickedIdx,
        mountedCount: endTarget.mountedCount,
        expectedLineCount: expectedShCount,
        actualLineCount: copiedShLines.length,
        setDataCount: shCopy.setDataCount,
        firstLine: copiedShLines[0]?.slice(0, 60),
        lastLine: copiedShLines.at(-1)?.slice(0, 60),
      };
      expect(copiedShLines.length, `Virtualized Changes copy should have exact ${expectedShCount} lines`).toBe(expectedShCount);
      if (SURFACE !== 'webkit' && shCopy.osText !== null) {
        expect(shCopy.osText.split('\n').length).toBe(expectedShCount);
      }

      // 1D-2: Drag / Selection starting on .cfc-hh AND on .cdl-gut -> Copy (no extra unselected lines)
      const megaCard = panel.locator('.cfc[data-path="src/mega-mixed.ts"]');
      await megaCard.locator('.cfc-head').scrollIntoViewIfNeeded();
      await scheduler.wait(300);
      if ((await megaCard.locator('.cfc-tw').getAttribute('aria-expanded')) !== 'true') {
        await megaCard.locator('.cfc-tw').click();
        await scheduler.wait(400);
      }
      await megaCard.locator('.cfc-hunk .cdl-row[data-row-index="2"]').first().waitFor({ state: 'visible' });
      const hhSelectionInfo = await megaCard.evaluate(() => {
        const hunk = document.querySelector<HTMLElement>('.cfc[data-path="src/mega-mixed.ts"] .cfc-hunk');
        if (!hunk) return null;
        const hh = hunk.querySelector<HTMLElement>('.cfc-hh');
        const r0 = hunk.querySelector<HTMLElement>('.cdl-row[data-row-index="0"] .cdl-code');
        const r1 = hunk.querySelector<HTMLElement>('.cdl-row[data-row-index="1"] .cdl-code');
        const r2 = hunk.querySelector<HTMLElement>('.cdl-row[data-row-index="2"] .cdl-code');
        if (!hh || !r0 || !r1 || !r2) return null;
        const range = document.createRange();
        range.setStart(hh, 0);
        range.setEnd(r2, r2.childNodes.length);
        const sel = window.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(range);
        return {
          hunkId: hunk.dataset.hunkId ?? null,
          expectedLines: [r0.textContent ?? '', r1.textContent ?? '', r2.textContent ?? ''],
        };
      });
      expect(hhSelectionInfo).not.toBeNull();
      await ctx.resetCopySpy();
      await page.keyboard.press(`${mod}+c`);
      await scheduler.wait(150);
      const hhCopy = await ctx.readClipboardText();
      const hhActual = hhCopy.setDataText ?? hhCopy.osText ?? '';
      const hhActualLines = hhActual.split('\n');
      copyReport['hunkHeaderStartCopy'] = {
        hunkId: hhSelectionInfo!.hunkId,
        expectedCount: 3,
        actualLineCount: hhActualLines.length,
        setDataCount: hhCopy.setDataCount,
        exactMatch: hhActual === hhSelectionInfo!.expectedLines.join('\n'),
        actualPreview: hhActualLines.slice(0, 6),
      };
      softCheck1(
        hhActualLines.length === 3 && hhActual === hhSelectionInfo!.expectedLines.join('\n'),
        `1D-2a (.cfc-hh start copy): expected 3 exact lines, got ${hhActualLines.length} lines (preview=${JSON.stringify(hhActualLines.slice(0, 4))})`,
      );

      // 1D-2b: Selection starting on .cdl-gut of row 1 to .cdl-code of row 3
      const gutSelectionInfo = await megaCard.evaluate(() => {
        const hunk = document.querySelector<HTMLElement>('.cfc[data-path="src/mega-mixed.ts"] .cfc-hunk');
        if (!hunk) return null;
        const g1 = hunk.querySelector<HTMLElement>('.cdl-row[data-row-index="1"] .cdl-gut');
        const c1 = hunk.querySelector<HTMLElement>('.cdl-row[data-row-index="1"] .cdl-code');
        const c2 = hunk.querySelector<HTMLElement>('.cdl-row[data-row-index="2"] .cdl-code');
        const c3 = hunk.querySelector<HTMLElement>('.cdl-row[data-row-index="3"] .cdl-code');
        if (!g1 || !c1 || !c2 || !c3) return null;
        const range = document.createRange();
        range.setStart(g1, 0);
        range.setEnd(c3, c3.childNodes.length);
        const sel = window.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(range);
        return {
          expectedLines: [c1.textContent ?? '', c2.textContent ?? '', c3.textContent ?? ''],
        };
      });
      expect(gutSelectionInfo).not.toBeNull();
      await ctx.resetCopySpy();
      await page.keyboard.press(`${mod}+c`);
      await scheduler.wait(150);
      const gutCopy = await ctx.readClipboardText();
      const gutActual = gutCopy.setDataText ?? gutCopy.osText ?? '';
      const gutActualLines = gutActual.split('\n');
      copyReport['gutterStartCopy'] = {
        expectedCount: 3,
        actualLineCount: gutActualLines.length,
        setDataCount: gutCopy.setDataCount,
        matchesExpected: gutActualLines.length === 3 && gutActual.includes(gutSelectionInfo!.expectedLines[2]!.trim()),
        actualPreview: gutActualLines.slice(0, 6),
      };
      softCheck1(
        gutActualLines.length === 3 && gutActual.includes(gutSelectionInfo!.expectedLines[2]!.trim()),
        `1D-2b (.cdl-gut start copy): expected 3 lines ending with row 3, got ${gutActualLines.length} lines`,
      );

      // 1D-3: Comment <textarea> Ctrl+A -> Copy (must NOT be hijacked by diff copy handler)
      const firstMegaRow = megaCard.locator('.cdl-row').first();
      await firstMegaRow.hover();
      const plusBtn = firstMegaRow.locator('.cdl-plus');
      await plusBtn.click({ force: true });
      const commentBox = panel.locator('.ccb textarea');
      await commentBox.waitFor({ state: 'visible' });
      const commentPayload = 'ADV_CHAOS_COMMENT_TEXT_7368_中文🚀';
      await commentBox.fill(commentPayload);
      await ctx.resetCopySpy();
      await page.keyboard.press(`${mod}+a`);
      await page.keyboard.press(`${mod}+c`);
      await scheduler.wait(150);
      const commentCopy = await ctx.readClipboardText();
      copyReport['commentTextareaCopy'] = commentCopy;
      expect(commentCopy.setDataCount, 'Diff copy handler must NOT intercept comment textarea copy').toBe(0);
      if (SURFACE !== 'webkit' && commentCopy.osText !== null) {
        expect(commentCopy.osText).toBe(commentPayload);
      }
      await page.keyboard.press('Escape');
      await commentBox.waitFor({ state: 'hidden' });

      // 1D-4: Real .cfc-stale banner copy (trigger real 500 on /fs:diff during Refresh, select banner text, copy)
      errors.allowIntentionalDiff500 = true;
      const failDiffRoute = async (route: Parameters<Parameters<Page['route']>[1]>[0]) => {
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'simulated diff fail' }) });
      };
      await page.route('**/fs:diff', failDiffRoute);
      try {
        await writeFile(join(session.home.workspace, 'src/mega-mixed.ts'), megaAfter + '// trigger stale\r\n');
        await panel.getByRole('button', { name: 'Refresh', exact: true }).click();
        const staleBanner = megaCard.locator('.cfc-stale');
        await staleBanner.waitFor({ state: 'visible', timeout: 10_000 });
        const bannerInfo = await staleBanner.evaluate((el) => {
          const span = el.querySelector<HTMLElement>('span') ?? el;
          const range = document.createRange();
          range.selectNodeContents(span);
          const sel = window.getSelection()!;
          sel.removeAllRanges();
          sel.addRange(range);
          return {
            bannerText: (span.textContent ?? '').trim(),
            computedUserSelect: getComputedStyle(span).userSelect,
            selectionString: sel.toString(),
          };
        });
        await ctx.resetCopySpy();
        await page.keyboard.press(`${mod}+c`);
        await scheduler.wait(150);
        const staleCopy = await ctx.readClipboardText();
        copyReport['staleBannerCopy'] = { ...bannerInfo, ...staleCopy };
        softCheck1(staleCopy.setDataCount === 0, `1D-4 (.cfc-stale banner copy): diff handler must NOT call setData (got count=${staleCopy.setDataCount}, text=${JSON.stringify(staleCopy.setDataText)})`);
        if (SURFACE !== 'webkit' && staleCopy.osText !== null) {
          if (bannerInfo.computedUserSelect === 'none') {
            softCheck1(
              staleCopy.osText === '__CHAOS_CLIP_SENTINEL__' || staleCopy.osText.trim() === bannerInfo.bannerText,
              `1D-4 (.cfc-stale banner copy): clipboard must not be overwritten with diff code (got ${JSON.stringify(staleCopy.osText)})`,
            );
          } else {
            softCheck1(
              staleCopy.osText.trim() === bannerInfo.bannerText,
              `1D-4 (.cfc-stale banner copy): expected ${JSON.stringify(bannerInfo.bannerText)}, got ${JSON.stringify(staleCopy.osText)}`,
            );
          }
        }
      } finally {
        await page.unroute('**/fs:diff', failDiffRoute);
        errors.allowIntentionalDiff500 = false;
        await writeFile(join(session.home.workspace, 'src/mega-mixed.ts'), megaAfter);
        await panel.getByRole('button', { name: 'Refresh', exact: true }).click();
        await scheduler.wait(600);
      }

      // 1D-5: FilePreview Ctrl+A -> Copy AND Click -> Scroll -> Shift+Click -> Copy on 1,500-line CRLF/CJK/Emoji file
      await megaCard.scrollIntoViewIfNeeded();
      await megaCard.getByRole('button', { name: 'Open in a tab', exact: true }).click();
      await page.locator('.fp-code .hl-code .hl-row').first().waitFor({ state: 'visible' });
      await page.locator('.fp-code .hl-code .hl-text span[style*="color"]').first().waitFor({ state: 'visible' });
      await scheduler.wait(400);

      const fpInfo = await page.evaluate(() => {
        const hl = document.querySelector<HTMLElement>('.fp-code .hl-code');
        const rows = document.querySelectorAll('.fp-code .hl-code .hl-row').length;
        const colored = document.querySelectorAll('.fp-code .hl-code .hl-text span[style*="color"]').length;
        return {
          virtualSelectionAttr: hl?.hasAttribute('data-virtual-selection') ?? false,
          mountedRows: rows,
          coloredSpans: colored,
        };
      });
      report['filePreviewShiki'] = fpInfo;
      expect(fpInfo.virtualSelectionAttr, 'FilePreview should virtualize 1,500-line file').toBe(true);
      expect(fpInfo.mountedRows).toBeLessThan(500);
      expect(fpInfo.coloredSpans).toBeGreaterThan(20);

      // Ctrl+A -> Ctrl+C in FilePreview
      await page.locator('.fp-code .hl-code .hl-text').first().click();
      await ctx.resetCopySpy();
      await page.keyboard.press(`${mod}+a`);
      await scheduler.wait(100);
      await page.keyboard.press(`${mod}+c`);
      await scheduler.wait(200);
      const fpAllCopy = await ctx.readClipboardText();
      const fpAllText = fpAllCopy.setDataText ?? fpAllCopy.osText ?? '';
      const expectedNormalized = megaAfter.replace(/\r\n/g, '\n');
      const actualNormalized = fpAllText.replace(/\r\n/g, '\n');
      copyReport['filePreviewCtrlA'] = {
        expectedLen: megaAfter.length,
        actualLen: fpAllText.length,
        exactCrlfMatch: fpAllText === megaAfter,
        normalizedMatch: actualNormalized === expectedNormalized,
        expectedLines: expectedNormalized.split('\n').length,
        actualLines: actualNormalized.split('\n').length,
        setDataCount: fpAllCopy.setDataCount,
      };
      expect(actualNormalized, 'FilePreview Ctrl+A copy must match exact 1,500-line file content').toBe(expectedNormalized);

      // Click -> Scroll -> Shift+Click -> Copy in FilePreview across virtualized boundary
      await page.locator('.fp-body').evaluate((el) => {
        el.scrollTop = 0;
      });
      await scheduler.wait(250);
      const fpLine5 = page.locator('.fp-code .hl-row[data-row-index="4"] .hl-text');
      await fpLine5.waitFor({ state: 'visible' });
      const fpStartBox = await fpLine5.boundingBox();
      await page.mouse.click(fpStartBox!.x + 6, fpStartBox!.y + fpStartBox!.height / 2);
      await scheduler.wait(150);
      await page.locator('.fp-body').evaluate((el) => {
        el.scrollTop = 4200;
      });
      await scheduler.wait(350);
      const fpEndIdx = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll<HTMLElement>('.fp-code .hl-row[data-row-index]'))
          .map((el) => ({ idx: Number(el.dataset.rowIndex), rect: el.getBoundingClientRect() }))
          .filter((r) => r.rect.top > 120 && r.rect.bottom < window.innerHeight - 60);
        return rows[Math.floor(rows.length / 2)]?.idx ?? -1;
      });
      expect(fpEndIdx).toBeGreaterThan(100);
      const fpEndEl = page.locator(`.fp-code .hl-row[data-row-index="${fpEndIdx}"] .hl-text`);
      const fpEndBox = await fpEndEl.boundingBox();
      const fpBodyBox = await page.locator('.fp-body').boundingBox();
      expect(fpEndBox).not.toBeNull();
      expect(fpBodyBox).not.toBeNull();
      const fpClickX = Math.min(fpEndBox!.x + fpEndBox!.width - 6, fpBodyBox!.x + fpBodyBox!.width - 28);
      await ctx.resetCopySpy();
      await page.keyboard.down('Shift');
      await page.mouse.click(fpClickX, fpEndBox!.y + fpEndBox!.height / 2);
      await page.keyboard.up('Shift');
      await scheduler.wait(150);
      const fpSelDiag = await page.evaluate(() => {
        const s = window.getSelection();
        return {
          isCollapsed: s?.isCollapsed ?? true,
          rangeCount: s?.rangeCount ?? 0,
          strLen: s?.toString().length ?? 0,
          anchorRow: (s?.anchorNode instanceof Element ? s.anchorNode : s?.anchorNode?.parentElement)?.closest('[data-row-index]')?.getAttribute('data-row-index') ?? null,
          focusRow: (s?.focusNode instanceof Element ? s.focusNode : s?.focusNode?.parentElement)?.closest('[data-row-index]')?.getAttribute('data-row-index') ?? null,
        };
      });
      await page.keyboard.press(`${mod}+c`);
      await scheduler.wait(200);
      const fpRangeCopy = await ctx.readClipboardText();
      const fpRangeActual = (fpRangeCopy.setDataText ?? fpRangeCopy.osText ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '');
      const fpRangeLines = fpRangeActual.split('\n');
      const expectedRangeLines = expectedNormalized.split('\n').slice(4, fpEndIdx + 1);
      copyReport['filePreviewShiftClick'] = {
        startIdx: 4,
        endIdx: fpEndIdx,
        fpClickX: Math.round(fpClickX),
        fpEndBoxRight: Math.round(fpEndBox!.x + fpEndBox!.width),
        fpBodyBoxRight: Math.round(fpBodyBox!.x + fpBodyBox!.width),
        fpSelDiag,
        expectedLineCount: expectedRangeLines.length,
        actualLineCount: fpRangeLines.length,
        middleLineMatches: fpRangeLines[Math.floor(fpRangeLines.length / 2)] === expectedRangeLines[Math.floor(expectedRangeLines.length / 2)],
        setDataCount: fpRangeCopy.setDataCount,
      };
      softCheck1(
        fpRangeLines.length === expectedRangeLines.length &&
          fpRangeLines[Math.floor(fpRangeLines.length / 2)] === expectedRangeLines[Math.floor(expectedRangeLines.length / 2)],
        `FilePreview Shift+Click across virtual gap: expected ${expectedRangeLines.length} lines, got ${fpRangeLines.length} (sel=${JSON.stringify(fpSelDiag)})`,
      );
      report['copy'] = copyReport;

      // Close FilePreview tab to return to Changes tab
      await panel.locator('.ptb-tab.on .ptb-x').click();
      await panel.locator('.cp-list').first().waitFor({ state: 'visible' });

      // 1E: Split view resize & horizontal scrollbar ratchet (1400 -> 700 -> 1400)
      await ctx.resizeViewport(1400, 1000);
      const splitBtn = panel.locator('.ctb-seg').getByRole('radio', { name: 'Split' }).or(
        panel.locator('.ctb-seg button', { hasText: 'Split' }),
      );
      if ((await splitBtn.count()) > 0 && (await splitBtn.first().isVisible())) {
        await splitBtn.first().click();
      } else {
        await panel.locator('.ctb-more').click();
        await page.locator('.ctb-display-menu').getByText('Split', { exact: true }).click();
      }
      await panel.locator('.cdl-split .cdl-srow').first().waitFor({ state: 'visible' });
      const shortCard = panel.locator('.cfc[data-path="src/short-lines.ts"]');
      await shortCard.scrollIntoViewIfNeeded();
      await scheduler.wait(300);

      const measureSplitRatchet = async () =>
        shortCard.evaluate((el) => ({
          innerWidth: window.innerWidth,
          srows: el.querySelectorAll('.cdl-srow').length,
          visibleSrows: Array.from(el.querySelectorAll<HTMLElement>('.cdl-srow')).filter(
            (r) => r.getBoundingClientRect().height > 0,
          ).length,
          hscrollBars: el.querySelectorAll('.cdl-hscroll').length,
          codeClientWidth: el.querySelector<HTMLElement>('.cdl-code')?.clientWidth ?? 0,
          codeScrollWidth: el.querySelector<HTMLElement>('.cdl-code')?.scrollWidth ?? 0,
        }));

      const at1400Before = await measureSplitRatchet();
      await ctx.resizeViewport(700, 1000);
      await shortCard.scrollIntoViewIfNeeded();
      await scheduler.wait(400);
      const at700 = await measureSplitRatchet();
      await ctx.resizeViewport(1400, 1000);
      await shortCard.scrollIntoViewIfNeeded();
      await scheduler.wait(500);
      const at1400After = await measureSplitRatchet();
      report['splitResizeRatchet'] = { at1400Before, at700, at1400After };

      expect(at700.visibleSrows, 'Split view at 700px must still render visible diff rows').toBeGreaterThan(0);
      expect(at1400After.visibleSrows, 'Split view restored to 1400px must render visible diff rows').toBeGreaterThan(0);
      expect(
        at1400After.hscrollBars,
        'Split view short-lines card must NOT keep a stuck horizontal scrollbar after 1400->700->1400 resize',
      ).toBe(at1400Before.hscrollBars);

      // 1F: Verify TurnDiffPanel renders cleanly when clicking edited file in TurnFilesSummary
      const turnFileBtn = page.locator('.turn-files button.tf-file').first();
      await turnFileBtn.scrollIntoViewIfNeeded();
      await turnFileBtn.click();
      await panel.locator('.td .hl-code .hl-row').first().waitFor({ state: 'visible' });
      await panel.locator('.td .hl-code .hl-text span[style*="color"]').first().waitFor({ state: 'visible' });
      const turnDiffStats = await panel.locator('.td').evaluate((el) => ({
        rows: el.querySelectorAll('.hl-row').length,
        colored: el.querySelectorAll('.hl-text span[style*="color"]').length,
      }));
      report['turnDiffPanel'] = turnDiffStats;
      expect(turnDiffStats.rows).toBeGreaterThan(0);
      expect(turnDiffStats.colored).toBeGreaterThan(0);

      report['suite1SoftFailures'] = suite1SoftFailures;
      expect(suite1SoftFailures, `Suite 1 failures: ${suite1SoftFailures.join(' | ')}`).toEqual([]);
      errors.assertClean('suite1-final');
      } finally {
        report['copy'] = report['copy'] ?? copyReport;
        report['suite1SoftFailures'] = report['suite1SoftFailures'] ?? suite1SoftFailures;
        report['errors'] = errors.snapshot();
        await saveReport('suite1-changes', report);
      }
    });
  });
});

it('Chaos Suite 2: Blob image cache >70 MiB concurrent eviction, same-path overwrite pixel check, and zero leak on Home', async () => {
  await withSession(current, async (session) => {
    const imgDir = join(session.home.workspace, 'chaos-imgs');
    await mkdir(imgDir, { recursive: true });

    // 6 large PNGs (~11.25 MiB each = 67.5 MiB > 64 MiB cache budget & > 10 MiB IMAGE_READ_MAX_BYTES)
    const bigColors: ReadonlyArray<readonly [number, number, number]> = [
      [220, 30, 30],   // big-0: RED
      [30, 200, 40],   // big-1: GREEN
      [30, 60, 220],   // big-2: BLUE
      [200, 200, 30],  // big-3: YELLOW
      [180, 40, 200],  // big-4: PURPLE
      [40, 190, 190],  // big-5: TEAL
    ];
    // 3 medium PNGs (~3.05 MiB each = 9.15 MiB -> readFile base64 > 2 MiB inlineLimit -> materializeLocalImage blob:)
    const medColors: ReadonlyArray<readonly [number, number, number]> = [
      [240, 140, 20],  // med-0: ORANGE
      [120, 220, 80],  // med-1: LIME
      [80, 140, 240],  // med-2: SKY
    ];

    let totalBytes = 0;
    for (let i = 0; i < bigColors.length; i++) {
      const buf = makeSolidUncompressedPng(2048, 1920, bigColors[i]!);
      totalBytes += buf.byteLength;
      await writeFile(join(imgDir, `big-${i}.png`), buf);
    }
    for (let i = 0; i < medColors.length; i++) {
      const buf = makeSolidUncompressedPng(1024, 1040, medColors[i]!);
      totalBytes += buf.byteLength;
      await writeFile(join(imgDir, `med-${i}.png`), buf);
    }
    await writeFile(join(imgDir, 'mutated.txt'), 'version-1\n');
    expect(totalBytes).toBeGreaterThan(70 * 1024 * 1024);

    const filler = Array.from({ length: 24 }, (_, k) => `- Detailed image review item ${k + 1} with spacing to force transcript virtualization.`).join('\n');

    const sidA = (await session.server.createSession({ title: 'Blob chaos session A' })).id;
    // Turn 1: 4 large PNGs (~45 MiB) in ONE turn!
    await appendTurn(
      session,
      sidA,
      'Show batch 1',
      [
        '### Batch 1 (4 large images in one turn)',
        '![big-0](chaos-imgs/big-0.png)',
        '![big-1](chaos-imgs/big-1.png)',
        '![big-2](chaos-imgs/big-2.png)',
        '![big-3](chaos-imgs/big-3.png)',
        filler,
      ].join('\n\n'),
    );
    // Turns 2-6: 5 more PNGs across turns (exceeding 64 MiB cache budget!)
    const multiImgs = ['big-4.png', 'big-5.png', 'med-0.png', 'med-1.png', 'med-2.png'];
    for (let i = 0; i < multiImgs.length; i++) {
      await appendTurn(
        session,
        sidA,
        `Show image ${multiImgs[i]}`,
        `### Turn ${i + 2}\n\n![${multiImgs[i]}](chaos-imgs/${multiImgs[i]})\n\n${filler}`,
      );
    }
    // Turn 7: final turn showing BOTH big-0.png (>10 MiB) and med-0.png (3 MiB) for overwrite pixel checks
    await appendTurn(
      session,
      sidA,
      'Show overwrite targets',
      [
        '### Overwrite Targets Turn',
        '![target-big](chaos-imgs/big-0.png)',
        '![target-med](chaos-imgs/med-0.png)',
        'SUITE2_READY_MARKER',
      ].join('\n\n'),
    );

    const sidB = await seed(session, 'Blob switch session B', 'SESSION_B_CLEAN_MARKER');
    await session.server.restart();

    const report: Record<string, unknown> = {
      surface: SURFACE,
      totalSeedImageMiB: Math.round((totalBytes / (1024 * 1024)) * 100) / 100,
    };

    await withChaosRenderer(session, async (ctx) => {
      const { page, errors } = ctx;
      try {
      await page.locator(`[data-session-id="${sidA}"] .t`).click();
      await page.getByText('SUITE2_READY_MARKER', { exact: true }).last().waitFor();

      const waitVisibleImgsLoaded = async (label: string) => {
        const deadline = Date.now() + 30_000;
        let stableGood = 0;
        let lastSnap: {
          totalImgs: number;
          visibleCount: number;
          brokenVisible: Array<{ alt: string; src: string; complete: boolean; naturalWidth: number; naturalHeight: number }>;
          blobSrcCount: number;
        } = { totalImgs: 0, visibleCount: 0, brokenVisible: [], blobSrcCount: 0 };

        while (Date.now() < deadline) {
          lastSnap = await page.evaluate(() => {
            const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('.panes.chat-scroll img'));
            const visible = imgs.filter((img) => {
              const r = img.getBoundingClientRect();
              return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight;
            });
            return {
              totalImgs: imgs.length,
              visibleCount: visible.length,
              brokenVisible: visible
                .filter((i) => !i.complete || i.naturalWidth <= 1 || i.src.startsWith('data:image/gif'))
                .map((i) => ({
                  alt: i.alt,
                  src: i.src.slice(0, 80),
                  complete: i.complete,
                  naturalWidth: i.naturalWidth,
                  naturalHeight: i.naturalHeight,
                })),
              blobSrcCount: imgs.filter((i) => i.src.startsWith('blob:')).length,
            };
          });
          if (lastSnap.visibleCount > 0 && lastSnap.brokenVisible.length === 0) {
            stableGood += 1;
            if (stableGood >= 2) break;
          } else {
            stableGood = 0;
          }
          await scheduler.wait(300);
        }
        expect(lastSnap.visibleCount, `${label}: expected visible images`).toBeGreaterThan(0);
        expect(lastSnap.brokenVisible, `${label}: zero broken visible images after settle`).toEqual([]);
        return lastSnap;
      };

      await waitVisibleImgsLoaded('initial-bottom');

      // 2A: Rapid scroll top <-> bottom 5x across >76 MiB of images
      const scrollSnapshots: unknown[] = [];
      for (let round = 1; round <= 5; round++) {
        await page.locator('.panes.chat-scroll').evaluate((el) => {
          el.scrollTop = 0;
        });
        await scheduler.wait(450);
        const topSnap = await waitVisibleImgsLoaded(`round-${round}-top`);

        await page.locator('.panes.chat-scroll').evaluate((el) => {
          el.scrollTop = Math.floor(el.scrollHeight * 0.45);
        });
        await scheduler.wait(350);
        const midSnap = await waitVisibleImgsLoaded(`round-${round}-mid`);

        await page.locator('.panes.chat-scroll').evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        await scheduler.wait(450);
        const botSnap = await waitVisibleImgsLoaded(`round-${round}-bottom`);
        scrollSnapshots.push({ round, top: topSnap, mid: midSnap, bot: botSnap });
      }
      report['scrollPasses'] = scrollSnapshots;
      const blobsAfterScroll = await ctx.blobStats();
      report['blobsAfterScroll'] = { created: blobsAfterScroll.created, revoked: blobsAfterScroll.revoked, activeCount: blobsAfterScroll.activeCount };
      expect(blobsAfterScroll.created, 'Large local PNGs must create real blob: URLs').toBeGreaterThanOrEqual(4);
      errors.assertClean('suite2-scroll-eviction');

      // 2B: Same-path overwrite pixel RGBA verification (both >10 MiB big-0.png and 3 MiB med-0.png)
      const sampleImageRgb = async (alt: string) =>
        page.evaluate((targetAlt) => {
          const imgs = Array.from(document.querySelectorAll<HTMLImageElement>(`.panes.chat-scroll img[alt="${targetAlt}"]`));
          const img = imgs.at(-1);
          if (!img || !img.complete || img.naturalWidth === 0) return null;
          const canvas = document.createElement('canvas');
          canvas.width = 16;
          canvas.height = 16;
          const c = canvas.getContext('2d')!;
          c.drawImage(img, 0, 0, 16, 16);
          const d = c.getImageData(8, 8, 1, 1).data;
          return { r: d[0]!, g: d[1]!, b: d[2]!, a: d[3]!, srcPrefix: img.src.slice(0, 24), w: img.naturalWidth, h: img.naturalHeight };
        }, alt);

      await page.locator('.panes.chat-scroll').evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await waitVisibleImgsLoaded('before-overwrite');
      const bigBefore = await sampleImageRgb('target-big');
      const medBefore = await sampleImageRgb('target-med');
      expect(bigBefore).not.toBeNull();
      expect(medBefore).not.toBeNull();
      expect(bigBefore!.r).toBeGreaterThan(180);
      expect(bigBefore!.g).toBeLessThan(70);
      expect(medBefore!.r).toBeGreaterThan(200);
      expect(medBefore!.g).toBeGreaterThan(100);
      expect(medBefore!.b).toBeLessThan(60);

      // Switch to Session B (SPA switch, no page reload), overwrite BOTH files at exact same path, switch back to Session A!
      await page.locator(`[data-session-id="${sidB}"] .t`).click();
      await page.getByText('SESSION_B_CLEAN_MARKER', { exact: true }).last().waitFor();
      await scheduler.wait(300);

      await writeFile(join(imgDir, 'big-0.png'), makeSolidUncompressedPng(2048, 1920, [20, 210, 220])); // CYAN
      await writeFile(join(imgDir, 'med-0.png'), makeSolidUncompressedPng(1024, 1040, [210, 30, 210])); // MAGENTA

      await page.locator(`[data-session-id="${sidA}"] .t`).click();
      await page.getByText('SUITE2_READY_MARKER', { exact: true }).last().waitFor();
      await page.locator('.panes.chat-scroll').evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await waitVisibleImgsLoaded('after-overwrite-reentry');
      const bigAfter = await sampleImageRgb('target-big');
      const medAfter = await sampleImageRgb('target-med');

      // Also test in-session mutating-tool invalidation on big-5.png (>10 MiB, TEAL -> BRIGHT YELLOW)
      await writeFile(join(imgDir, 'big-5.png'), makeSolidUncompressedPng(2048, 1920, [245, 235, 20]));
      session.model.script(
        read('chaos-imgs/mutated.txt'),
        edit({ path: 'chaos-imgs/mutated.txt', old_string: 'version-1', new_string: 'version-2' }),
        say('In-session refreshed ![target-live-big](chaos-imgs/big-5.png)\n\nSUITE2_LIVE_MUTATED'),
      );
      await session.server.prompt(sidA, 'Refresh image');
      await session.server.waitIdle(sidA, {
        onInteraction: async () => {
          const approveBtn = page.locator('.appr').getByRole('button', { name: 'Approve', exact: true }).first();
          await approveBtn.waitFor({ state: 'visible', timeout: 10_000 });
          await approveBtn.click();
        },
      });
      await page.getByText('SUITE2_LIVE_MUTATED', { exact: true }).last().waitFor();
      await waitVisibleImgsLoaded('after-live-mutating-tool');
      const liveBigAfter = await sampleImageRgb('target-live-big');

      report['samePathOverwrite'] = { bigBefore, medBefore, bigAfter, medAfter, liveBigAfter };
      expect(bigAfter, 'big-0.png (>10 MiB) must render after overwrite').not.toBeNull();
      expect(bigAfter!.r, 'big-0.png (>10 MiB) must show NEW CYAN color, not stale RED').toBeLessThan(60);
      expect(bigAfter!.g).toBeGreaterThan(180);
      expect(bigAfter!.b).toBeGreaterThan(180);

      expect(medAfter, 'med-0.png (3 MiB) must render after overwrite').not.toBeNull();
      expect(medAfter!.r, 'med-0.png (3 MiB) must show NEW MAGENTA color, not stale ORANGE').toBeGreaterThan(180);
      expect(medAfter!.g).toBeLessThan(70);
      expect(medAfter!.b).toBeGreaterThan(180);

      expect(liveBigAfter, 'in-session mutated big-5.png must render NEW YELLOW color').not.toBeNull();
      expect(liveBigAfter!.r).toBeGreaterThan(210);
      expect(liveBigAfter!.g).toBeGreaterThan(200);
      expect(liveBigAfter!.b).toBeLessThan(60);
      errors.assertClean('suite2-overwrite');

      // 2C: Rapid session switch 15x -> navigate away to Home -> assert activeBlobUrls === 0
      for (let i = 0; i < 15; i++) {
        const target = i % 2 === 0 ? sidB : sidA;
        await page.locator(`[data-session-id="${target}"] .t`).click();
        await scheduler.wait(110);
      }
      await page.locator('.btn-new-chat').click();
      await waitForFeedback(input(page));
      // Wait for deferred setTimeout(..., 0) releases and in-flight downloads to settle cleanly
      await page.waitForFunction(
        () => {
          const st = (window as unknown as { __chaosBlobs?: { active: Map<string, unknown> } }).__chaosBlobs;
          return st ? st.active.size === 0 : true;
        },
        undefined,
        { timeout: 10_000 },
      ).catch(() => {});
      await scheduler.wait(500);
      const finalBlobs = await ctx.blobStats();
      report['finalBlobsOnHome'] = finalBlobs;
      expect(
        finalBlobs.activeCount,
        `ZERO leaked blob URLs expected on Home after 15 rapid switches, found: ${JSON.stringify(finalBlobs.active)}`,
      ).toBe(0);

      errors.assertClean('suite2-final');
      } finally {
        report['errors'] = errors.snapshot();
        await saveReport('suite2-blob-cache', report);
      }
    });
  });
});

it('Chaos Suite 3: 80-turn virtualized Ctrl+F search, scroll stall, Markdown tables/punctuation, and #7167 AgentDetailPanel KeepAlive', async () => {
  await withSession(current, async (session) => {
    const imgDir = join(session.home.workspace, 's3-imgs');
    await mkdir(imgDir, { recursive: true });
    await writeFile(join(imgDir, 'tiny.png'), makeSolidUncompressedPng(160, 120, [90, 140, 210]));

    const sid = (await session.server.createSession({ title: 'Chaos 80-turn search & markdown' })).id;

    const makeLargeCodeBlock = (turn: number, includeNeedle: boolean) => {
      const lines = Array.from({ length: 36 }, (_, idx) => {
        const extra = includeNeedle && idx === 18 ? 'CHAOS_NEEDLE_7370' : `token_${idx}`;
        return `export function shadowCode_${turn}_${idx}(input: string): string { return input + "::${extra}::" + "x".repeat(28); }`;
      });
      return `\`\`\`ts\n${lines.join('\n')}\n\`\`\``;
    };

    const makeSmallCodeBlock = (turn: number, includeNeedle: boolean) =>
      `\`\`\`ts\nconst small_${turn} = "${includeNeedle ? 'CHAOS_NEEDLE_7370' : 'plain'}";\nexport const ok_${turn} = small_${turn}.length;\n\`\`\``;

    const makeWideTable = (turn: number) => {
      const headers = Array.from({ length: 12 }, (_, c) => `ColumnHeader_${c + 1}_T${turn}`);
      const sep = Array.from({ length: 12 }, () => '---');
      const row1 = Array.from({ length: 12 }, (_, c) => `LongCellValue_Row1_Col${c + 1}_Turn${turn}`);
      const row2 = Array.from({ length: 12 }, (_, c) => `LongCellValue_Row2_Col${c + 1}_Turn${turn}`);
      return `| ${headers.join(' | ')} |\n| ${sep.join(' | ')} |\n| ${row1.join(' | ')} |\n| ${row2.join(' | ')} |`;
    };

    const frequentRun = Array.from({ length: 20 }, () => 'FREQUENT_HIT').join(' ');

    // Calculate exact ground truth visible hits of CHAOS_NEEDLE_7370 across all 80 turns:
    let expectedVisibleNeedleHits = 0;
    for (let t = 1; t <= 80; t++) {
      const parts: string[] = [`### Turn ${t} Overview`, frequentRun];

      if (t % 4 === 1) {
        parts.push(`Normal prose finding in turn ${t}: CHAOS_NEEDLE_7370 verified.`);
        expectedVisibleNeedleHits += 1;
      }
      if (t % 8 === 2) {
        parts.push(makeSmallCodeBlock(t, true));
        expectedVisibleNeedleHits += 1;
      }
      if (t % 10 === 3) {
        // Large code block > 2,000 chars -> renders inside Shadow DOM <diffs-container>
        parts.push(makeLargeCodeBlock(t, true));
        expectedVisibleNeedleHits += 1;
      }
      if (t % 16 === 4) {
        parts.push(makeWideTable(t));
      }
      if (t % 20 === 5) {
        // Open details + nested closed details + details containing fenced markdown
        parts.push(
          [
            '<details open><summary>Open Details Section</summary>',
            '',
            `Visible inside open details turn ${t}: CHAOS_NEEDLE_7370.`,
            '',
            '```ts',
            `const insideDetails_${t} = "CHAOS_NEEDLE_7370";`,
            '```',
            '',
            '<details><summary>Nested Closed Summary</summary>',
            '',
            'Hidden nested body CHAOS_NEEDLE_7370 must not count while closed.',
            '',
            '</details>',
            '</details>',
          ].join('\n'),
        );
        expectedVisibleNeedleHits += 2;
      }
      if (t % 20 === 6) {
        // ~~~md preview block
        parts.push(
          `~~~md\n# Markdown Preview ${t}\nPreview snippet containing CHAOS_NEEDLE_7370 here.\n~~~`,
        );
        expectedVisibleNeedleHits += 1;
      }
      if (t === 78) {
        // Chinese punctuation run right after inline code + local image for re-render survival test
        parts.push(
          '中文排版验证 `render_node`。，！？继续校验 **重点项**。，！？\n\n![s3-img](s3-imgs/tiny.png)',
        );
      }
      if (t === 79) {
        // Subagent tool call opening AgentDetailPanel (#7167 KeepAlive)
        const subagentReply = [
          '### Subagent Detailed Audit',
          makeWideTable(790),
          makeLargeCodeBlock(790, false),
          ...Array.from({ length: 18 }, (_, k) => `#### Subagent Section ${k + 1}\nSubagent audit paragraph ${k + 1} with enough vertical content to scroll cleanly inside AgentDetailPanel.`),
        ].join('\n\n');
        session.model.script(
          agent({
            prompt: 'Audit wide tables and large Shadow DOM code blocks.',
            description: 'Chaos subagent audit',
            subagent_type: 'explore',
          }),
          say(`Subagent finished audit for turn ${t}.\n\n${frequentRun}`),
        );
        session.model.lane('subagent').script(say(subagentReply));
        await session.server.prompt(sid, `Run subagent audit on turn ${t}`);
        const end = await session.server.waitIdle(sid);
        expect(end.last_turn_outcome).toBe('completed');
        continue;
      }
      if (t === 80) {
        // Final visible turn with wide table, closed <details> toggle target, Chinese punctuation, and ~~~md preview
        parts.push(
          makeWideTable(80),
          '最终验证 `final_token`。，！？\n\n![s3-img-final](s3-imgs/tiny.png)',
          '<details><summary>Toggleable Chaos Details</summary>\n\nHidden toggle target: CHAOS_NEEDLE_7370 and DETAILS_TOGGLE_UNIQUE.\n\n</details>',
          '~~~md\n## Final MD Preview\nInside final preview CHAOS_NEEDLE_7370.\n~~~',
          'SUITE3_READY_MARKER',
        );
        expectedVisibleNeedleHits += 1; // from ~~~md preview; closed <details> does NOT count initially
      }

      await appendTurn(session, sid, `Turn prompt ${t}`, parts.join('\n\n'));
    }

    await session.server.restart();

    const report: Record<string, unknown> = {
      surface: SURFACE,
      expectedVisibleNeedleHits,
    };

    await withChaosRenderer(session, async (ctx) => {
      const { page, errors, mod } = ctx;
      const suite3SoftFailures: string[] = [];
      const softCheck3 = (cond: boolean, msg: string) => {
        if (!cond) suite3SoftFailures.push(msg);
      };
      try {
      await page.locator(`[data-session-id="${sid}"] .t`).click();
      await page.getByText('SUITE3_READY_MARKER', { exact: true }).last().waitFor();
      await scheduler.wait(800);

      // Load all older paginated pages so all 80 turns are present in the virtualized transcript list!
      const paneBox = await page.locator('.panes.chat-scroll').boundingBox();
      expect(paneBox).not.toBeNull();
      await page.mouse.move(paneBox!.x + paneBox!.width / 2, paneBox!.y + paneBox!.height / 2);
      await page.mouse.wheel(0, -400);
      await scheduler.wait(250);
      let loadedTurn1 = false;
      for (let attempt = 0; attempt < 20; attempt++) {
        await page.locator('.panes.chat-scroll').evaluate((el) => {
          el.scrollTop = 0;
        });
        await page.mouse.wheel(0, -250);
        await scheduler.wait(450);
        const hasTurn1 = await page.evaluate(() => {
          const text = document.querySelector('.panes.chat-scroll')?.textContent ?? '';
          return text.includes('Turn 1 Overview') || text.includes('Turn prompt 1');
        });
        if (hasTurn1) {
          loadedTurn1 = true;
          break;
        }
      }
      report['loadedAll80Turns'] = loadedTurn1;
      expect(loadedTurn1, 'All 80 paginated turns must load when scrolling to top').toBe(true);

      // Return to bottom so Turns 1..70 are virtualized offscreen while Turn 80 is mounted!
      await page.locator('.panes.chat-scroll').evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await page.getByText('SUITE3_READY_MARKER', { exact: true }).last().waitFor();
      await scheduler.wait(900);

      // Verify virtualization is active on 80-turn session
      const initialMountedRows = await page.evaluate(
        () => document.querySelectorAll('.panes.chat-scroll [data-row-key]').length,
      );
      report['initialMountedRows'] = initialMountedRows;
      expect(initialMountedRows, '80-turn transcript must be virtualized').toBeLessThan(80);

      // Check 3F-a: .md-table-actions placement on first paint / mount and after hover + toggle
      const tableCheck = await page.evaluate(() => {
        const wrappers = Array.from(document.querySelectorAll<HTMLElement>('.panes.chat-scroll .table-node-wrapper'));
        const results = wrappers.map((wrapper) => {
          const host = wrapper.parentElement!;
          const actions = host.querySelector<HTMLElement>('.md-table-actions');
          const wRect = wrapper.getBoundingClientRect();
          const aRect = actions?.getBoundingClientRect() ?? null;
          const vis = actions ? getComputedStyle(actions).visibility : 'missing';
          return {
            hasActions: Boolean(actions),
            visibility: vis,
            wrapperTop: Math.round(wRect.top),
            actionsTop: aRect ? Math.round(aRect.top) : null,
            actionsLeft: aRect ? Math.round(aRect.left) : null,
            topDelta: aRect ? Math.round(Math.abs(aRect.top - wRect.top)) : null,
          };
        });
        return results;
      });
      report['tableActionsPlacement'] = tableCheck;
      expect(tableCheck.length).toBeGreaterThan(0);
      for (const tc of tableCheck) {
        expect(tc.hasActions).toBe(true);
        if (tc.visibility !== 'hidden' && tc.topDelta !== null) {
          expect(tc.topDelta, '.md-table-actions must align with its table top, never misplaced at (0,0)').toBeLessThanOrEqual(12);
        }
      }

      // Check 3F-b: Chinese punctuation md-punctuation-run survives after local image load
      await page.waitForFunction(() => {
        const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('.panes.chat-scroll img'));
        return imgs.length > 0 && imgs.every((i) => i.complete && i.naturalWidth > 0);
      });
      await scheduler.wait(250);
      const punctCheck = await page.evaluate(() => {
        const runs = Array.from(document.querySelectorAll<HTMLElement>('.panes.chat-scroll .text-node.md-punctuation-run'));
        return {
          count: runs.length,
          samples: runs.slice(0, 5).map((r) => ({ text: r.textContent, whiteSpace: getComputedStyle(r).whiteSpace })),
        };
      });
      report['punctuationRunAfterImageLoad'] = punctCheck;
      expect(punctCheck.count, 'md-punctuation-run must survive re-render after image load').toBeGreaterThan(0);
      expect(punctCheck.samples[0]!.whiteSpace).toBe('nowrap');

      // Check 3A: Open Ctrl+F from focused composer, verify ground-truth count + Enter x20 + Shift+Enter x10
      const composer = input(page);
      await composer.click();
      await page.keyboard.press(`${mod}+f`);
      const searchInput = page.locator('.tsearch-input');
      await searchInput.waitFor({ state: 'visible' });
      await searchInput.fill('CHAOS_NEEDLE_7370');
      const countEl = page.locator('.tsearch-foot-wrap.open .tsearch-count');
      await countEl.waitFor({ state: 'visible' });
      await scheduler.wait(450);

      const parseCounter = (label: string) => {
        const m = /(\d+)\s*\/\s*(\d+)(\+?)/.exec(label);
        if (!m) return null;
        return { current: Number(m[1]), total: Number(m[2]), capped: m[3] === '+', raw: label };
      };

      const initialCountLabel = (await countEl.textContent())?.trim() ?? '';
      const initialParsed = parseCounter(initialCountLabel);
      // Forensic DOM inspection of mounted rows to pinpoint ANY model-vs-DOM count mismatch!
      const mountedSearchForensics = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll<HTMLElement>('.panes.chat-scroll [data-row-key]'));
        return rows.map((row) => {
          const text = row.innerText ?? '';
          const rawText = row.textContent ?? '';
          const details = Array.from(row.querySelectorAll('details')).map((d) => ({
            open: d.open,
            summary: d.querySelector('summary')?.textContent?.trim() ?? '',
            innerHasNeedle: (d.innerText ?? '').includes('CHAOS_NEEDLE_7370'),
            rawHasNeedle: (d.textContent ?? '').includes('CHAOS_NEEDLE_7370'),
          }));
          const diffs = Array.from(row.querySelectorAll('diffs-container')).map((dc) => ({
            hasShadow: dc.shadowRoot !== null,
            shadowNeedleCount: ((dc.shadowRoot?.textContent ?? '').match(/CHAOS_NEEDLE_7370/g) ?? []).length,
            fallbackCount: dc.closest('.code-block-container')?.querySelectorAll('pre.code-pre-fallback').length ?? 0,
            fallbackVisible: Array.from(dc.closest('.code-block-container')?.querySelectorAll<HTMLElement>('pre.code-pre-fallback') ?? []).map((p) => p.getBoundingClientRect().height > 0),
          }));
          const codeBlocks = Array.from(row.querySelectorAll<HTMLElement>('.code-block-container')).map((cb) => ({
            headerTitle: cb.querySelector('.code-header-title')?.textContent?.trim() ?? '',
            previewActive: cb.classList.contains('markdown-preview-active'),
            innerNeedleCount: ((cb.innerText ?? '').match(/CHAOS_NEEDLE_7370/g) ?? []).length,
            rawNeedleCount: ((cb.textContent ?? '').match(/CHAOS_NEEDLE_7370/g) ?? []).length,
          }));
          return {
            key: row.getAttribute('data-row-key'),
            innerNeedleCount: (text.match(/CHAOS_NEEDLE_7370/g) ?? []).length,
            rawNeedleCount: (rawText.match(/CHAOS_NEEDLE_7370/g) ?? []).length,
            details,
            diffs,
            codeBlocks,
          };
        }).filter((r) => r.rawNeedleCount > 0 || r.details.length > 0 || r.diffs.length > 0 || r.codeBlocks.length > 0);
      });
      report['searchGroundTruth'] = { initialCountLabel, initialParsed, expectedVisibleNeedleHits, mountedSearchForensics };
      expect(initialParsed, `Search counter must be valid: "${initialCountLabel}"`).not.toBeNull();
      softCheck3(
        initialParsed!.total === expectedVisibleNeedleHits,
        `Ctrl+F initial total mismatch: got ${initialParsed!.total}, expected ${expectedVisibleNeedleHits}`,
      );

      const verifyActiveRingVisible = async (stepLabel: string) => {
        await page.waitForFunction(
          () => {
            const ring = document.querySelector<HTMLElement>('.tsearch-ring');
            const pane = document.querySelector<HTMLElement>('.panes.chat-scroll');
            if (!ring || !pane) return false;
            const rr = ring.getBoundingClientRect();
            const pr = pane.getBoundingClientRect();
            return rr.width > 0 && rr.height > 0 && rr.bottom >= pr.top - 4 && rr.top <= pr.bottom + 4;
          },
          undefined,
          { timeout: 10_000 },
        );
        const label = ((await countEl.textContent()) ?? '').trim();
        const parsed = parseCounter(label);
        expect(parsed, `${stepLabel}: counter must not be NaN/0/broken ("${label}")`).not.toBeNull();
        expect(parsed!.current).toBeGreaterThan(0);
        expect(parsed!.total).toBeGreaterThan(0);
        return parsed!;
      };

      const navTrace: Array<{ dir: string; current: number; total: number; driftNote?: unknown }> = [];
      let prevIdx = initialParsed!.current;
      let prevTotal = initialParsed!.total;
      const captureDriftContext = async () =>
        page.evaluate(() => {
          const rows = Array.from(document.querySelectorAll<HTMLElement>('.panes.chat-scroll [data-row-key]'));
          return rows.map((row) => ({
            key: row.getAttribute('data-row-key'),
            heading: row.querySelector('h3')?.textContent?.trim() ?? null,
            details: Array.from(row.querySelectorAll('details')).map((d) => ({
              open: d.open,
              summary: d.querySelector('summary')?.textContent?.trim() ?? '',
              outerHtmlSnippet: d.outerHTML.slice(0, 180),
            })),
            diffs: Array.from(row.querySelectorAll('diffs-container')).map((dc) => ({
              hasShadow: dc.shadowRoot !== null,
              shadowHasNeedle: (dc.shadowRoot?.textContent ?? '').includes('CHAOS_NEEDLE_7370'),
              hostHidden: dc.closest('[data-markstream-host-hidden]')?.getAttribute('data-markstream-host-hidden') ?? null,
              editorVis: dc.closest<HTMLElement>('.code-editor-container')?.style.visibility ?? null,
              fallbackVisible: Array.from(dc.closest('.code-block-container')?.querySelectorAll<HTMLElement>('pre.code-pre-fallback') ?? []).map((p) => ({
                h: Math.round(p.getBoundingClientRect().height),
                hasNeedle: (p.textContent ?? '').includes('CHAOS_NEEDLE_7370'),
              })),
            })),
          })).filter((r) => r.details.length > 0 || r.diffs.length > 0);
        });

      for (let i = 0; i < 20; i++) {
        await page.keyboard.press('Enter');
        await scheduler.wait(260);
        const cur = await verifyActiveRingVisible(`Enter-${i + 1}`);
        if (cur.current === prevIdx) {
          softCheck3(false, `Enter #${i + 1} counter stuck at ${prevIdx}/${cur.total}`);
        }
        let driftNote: unknown;
        if (cur.total !== prevTotal) {
          driftNote = { from: prevTotal, to: cur.total, mounted: await captureDriftContext() };
          softCheck3(false, `Ctrl+F total drifted during Enter #${i + 1}: ${prevTotal} -> ${cur.total}`);
          prevTotal = cur.total;
        }
        prevIdx = cur.current;
        navTrace.push({ dir: 'next', current: cur.current, total: cur.total, ...(driftNote ? { driftNote } : {}) });
      }
      for (let i = 0; i < 10; i++) {
        await page.keyboard.press('Shift+Enter');
        await scheduler.wait(260);
        const cur = await verifyActiveRingVisible(`Shift+Enter-${i + 1}`);
        if (cur.current === prevIdx) {
          softCheck3(false, `Shift+Enter #${i + 1} counter stuck at ${prevIdx}/${cur.total}`);
        }
        let driftNote: unknown;
        if (cur.total !== prevTotal) {
          driftNote = { from: prevTotal, to: cur.total, mounted: await captureDriftContext() };
          softCheck3(false, `Ctrl+F total drifted during Shift+Enter #${i + 1}: ${prevTotal} -> ${cur.total}`);
          prevTotal = cur.total;
        }
        prevIdx = cur.current;
        navTrace.push({ dir: 'prev', current: cur.current, total: cur.total, ...(driftNote ? { driftNote } : {}) });
      }
      report['searchNavigation'] = { steps: navTrace.length, fullTrace: navTrace.map((x) => `${x.dir}:${x.current}/${x.total}`), drifts: navTrace.filter((x) => x.driftNote !== undefined) };
      errors.assertClean('suite3-search-navigation');

      // Check 3B: High-frequency token (>1000 matches) displays 1000+ cap cleanly without freezing
      const tCapStart = performance.now();
      await searchInput.fill('FREQUENT_HIT');
      await page.waitForFunction(
        () => /1000\+/.test(document.querySelector('.tsearch-count')?.textContent ?? ''),
        undefined,
        { timeout: 10_000 },
      );
      const capMs = Math.round(performance.now() - tCapStart);
      const capLabel = ((await countEl.textContent()) ?? '').trim();
      for (let i = 0; i < 4; i++) {
        await page.keyboard.press('Enter');
        await scheduler.wait(120);
      }
      const capAfterNav = ((await countEl.textContent()) ?? '').trim();
      report['highFreqCap'] = { capMs, capLabel, capAfterNav };
      expect(capLabel).toMatch(/1000\+/);
      expect(capMs).toBeLessThan(8000);

      // Check 3C: Toggle <details> open/closed while Ctrl+F is open -> match count updates dynamically
      await page.locator('.panes.chat-scroll').evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await scheduler.wait(350);
      await searchInput.fill('DETAILS_TOGGLE_UNIQUE');
      await scheduler.wait(450);
      const readDetailsState = async () =>
        page.evaluate(() => {
          const details = Array.from(document.querySelectorAll<HTMLDetailsElement>('details')).find((d) =>
            (d.querySelector('summary')?.textContent ?? '').includes('Toggleable Chaos Details'),
          );
          const countText = (document.querySelector('.tsearch-count')?.textContent ?? '').trim();
          const rangeRectCount = (() => {
            if (!details) return -1;
            const walker = document.createTreeWalker(details, NodeFilter.SHOW_TEXT);
            let node: Node | null;
            while ((node = walker.nextNode())) {
              const idx = (node.nodeValue ?? '').indexOf('DETAILS_TOGGLE_UNIQUE');
              if (idx >= 0) {
                const r = document.createRange();
                r.setStart(node, idx);
                r.setEnd(node, idx + 'DETAILS_TOGGLE_UNIQUE'.length);
                return r.getClientRects().length;
              }
            }
            return -2;
          })();
          return {
            found: Boolean(details),
            open: details?.open ?? null,
            hasOpenAttr: details?.hasAttribute('open') ?? null,
            countText,
            rangeRectCount,
          };
        });
      const detailsBefore = await readDetailsState();
      const toggleSummary = page.locator('details summary', { hasText: 'Toggleable Chaos Details' }).last();
      await toggleSummary.scrollIntoViewIfNeeded();
      await toggleSummary.click();
      await scheduler.wait(1000);
      const detailsAfterOpen = await readDetailsState();
      await toggleSummary.click();
      await scheduler.wait(1200);
      const detailsAfterClose = await readDetailsState();
      report['detailsToggleSearch'] = { detailsBefore, detailsAfterOpen, detailsAfterClose };
      softCheck3(
        detailsBefore.open === false && !/\b1\/1\b/.test(detailsBefore.countText),
        `3C closed details initially matched: ${JSON.stringify(detailsBefore)}`,
      );
      softCheck3(
        detailsAfterOpen.open === true && /\b1\/1\b/.test(detailsAfterOpen.countText),
        `3C opening details did not update search to 1/1: ${JSON.stringify(detailsAfterOpen)}`,
      );
      softCheck3(
        detailsAfterClose.open === false && !/\b1\/1\b/.test(detailsAfterClose.countText),
        `3C closing details did not clear 1/1 search hit: ${JSON.stringify(detailsAfterClose)}`,
      );
      // Restore search to CHAOS_NEEDLE_7370 for the continuous 8,000px scroll test!
      await searchInput.fill('CHAOS_NEEDLE_7370');
      await scheduler.wait(350);

      // Check 3D: Continuous 8,000px scroll while Ctrl+F is open — measure frame intervals (assert NO 1500ms stall)
      const scrollPerf = await page.evaluate(async () => {
        const pane = document.querySelector<HTMLElement>('.panes.chat-scroll')!;
        pane.scrollTop = pane.scrollHeight;
        const deltas: number[] = [];
        let running = true;
        let last = performance.now();
        const tick = (now: number) => {
          deltas.push(now - last);
          last = now;
          if (running) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);

        const targetTravel = 8000;
        const steps = 64;
        const stepPx = targetTravel / steps;
        for (let i = 0; i < steps; i++) {
          pane.scrollTop = Math.max(0, pane.scrollTop - stepPx);
          await new Promise((r) => setTimeout(r, 25));
        }
        await new Promise((r) => setTimeout(r, 250));
        running = false;
        deltas.sort((a, b) => a - b);
        const pct = (p: number) => Math.round((deltas[Math.min(deltas.length - 1, Math.floor(deltas.length * p))] ?? 0) * 10) / 10;
        return {
          frames: deltas.length,
          p50Ms: pct(0.5),
          p95Ms: pct(0.95),
          maxMs: Math.round((deltas.at(-1) ?? 0) * 10) / 10,
          over100Ms: deltas.filter((d) => d > 100).length,
          over500Ms: deltas.filter((d) => d > 500).length,
          over1000Ms: deltas.filter((d) => d > 1000).length,
        };
      });
      report['scrollWhileSearchOpen'] = scrollPerf;
      expect(scrollPerf.maxMs, `Continuous 8000px scroll with Ctrl+F open must NOT stall >= 1000ms (got ${scrollPerf.maxMs}ms)`).toBeLessThan(1000);

      // Check 3E: Press Escape and verify focus returns properly to prior focused element (composer)
      await searchInput.focus();
      await page.keyboard.press('Escape');
      await page.locator('.tsearch').waitFor({ state: 'hidden' });
      const activeAfterEsc = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        return {
          tag: el?.tagName ?? null,
          role: el?.getAttribute('role') ?? null,
          ariaLabel: el?.getAttribute('aria-label') ?? null,
          isComposer: Boolean(el?.closest('[role="combobox"][aria-label="Message input"]') || el?.getAttribute('aria-label') === 'Message input'),
        };
      });
      report['escapeFocusRestore'] = activeAfterEsc;
      expect(activeAfterEsc.isComposer, `Escape from Ctrl+F must restore focus to composer, got ${JSON.stringify(activeAfterEsc)}`).toBe(true);
      errors.assertClean('suite3-search-escape');

      // Check 3G: #7167 Subagent AgentDetailPanel KeepAlive lifecycle (scroll + wide table + codebar survive deactivate/reactivate)
      await page.locator('.panes.chat-scroll').evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await scheduler.wait(400);
      const turn79Text = page.getByText('Subagent finished audit for turn 79', { exact: false }).last();
      await turn79Text.scrollIntoViewIfNeeded();
      await scheduler.wait(250);
      // Unfold any collapsed TurnFold / ActivityRun disclosure around Turn 79 so the AgentTool card is clickable
      const turn79Row = turn79Text.locator('xpath=ancestor::*[@data-row-key][1]');
      for (let attempt = 0; attempt < 3; attempt++) {
        const collapsedHeads = turn79Row.locator('button.tf-head[aria-expanded="false"], button.ar-head[aria-expanded="false"]');
        const count = await collapsedHeads.count();
        if (count === 0) break;
        await collapsedHeads.first().click();
        await scheduler.wait(250);
      }
      const agentCard = turn79Row.locator('.ag-card.clickable').last();
      await agentCard.waitFor({ state: 'visible', timeout: 10_000 });
      await agentCard.scrollIntoViewIfNeeded();
      await agentCard.click();

      const panel = page.getByRole('complementary', { name: 'Detail panel' });
      const agentTranscript = panel.locator('.agent-panel .agent-transcript');
      await agentTranscript.waitFor({ state: 'visible' });
      await agentTranscript.locator('.table-node-wrapper').first().waitFor({ state: 'visible' });
      await scheduler.wait(500);

      const agentBefore = await agentTranscript.evaluate((el) => {
        el.scrollTop = 250;
        const scrolled = el.scrollTop;
        const hasDiffsShadow = Array.from(el.querySelectorAll('diffs-container')).some((d) => d.shadowRoot !== null);
        const tableActions = el.querySelectorAll('.md-table-actions').length;
        return { scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, scrolled, hasDiffsShadow, tableActions };
      });
      expect(agentBefore.scrollHeight).toBeGreaterThan(agentBefore.clientHeight);
      expect(agentBefore.scrolled).toBeGreaterThan(0);

      // Remember Agent tab id, switch away to Changes tab (deactivates KeepAlive), then switch back!
      const agentTabId = await panel.locator('.ptb-tab.on').getAttribute('data-panel-tab-id');
      expect(agentTabId).toBeTruthy();

      await input(page).click();
      await page.keyboard.press(`${mod}+Shift+G`);
      await panel.locator('.cp').waitFor({ state: 'visible' });
      await scheduler.wait(350);

      // Switch back to AgentDetailPanel tab (reactivates KeepAlive!)
      await panel.locator(`.ptb-tab[data-panel-tab-id="${agentTabId}"] .ptb-tab-main`).click();
      await agentTranscript.waitFor({ state: 'visible' });
      await scheduler.wait(450);

      const agentAfter = await agentTranscript.evaluate((el) => {
        const beforeMove = el.scrollTop;
        el.scrollTop = 0;
        const atZero = el.scrollTop;
        el.scrollTop = 320;
        const atMoved = el.scrollTop;
        const wrapper = el.querySelector<HTMLElement>('.table-node-wrapper');
        const actions = wrapper?.parentElement?.querySelector<HTMLElement>('.md-table-actions');
        const wRect = wrapper?.getBoundingClientRect();
        const aRect = actions?.getBoundingClientRect();
        const codebars = el.querySelectorAll('.md-code-scrollbar').length;
        return {
          beforeMove,
          atZero,
          atMoved,
          hasActions: Boolean(actions),
          topDelta: wRect && aRect ? Math.round(Math.abs(aRect.top - wRect.top)) : null,
          codebars,
        };
      });
      // Click widen toggle on table inside reactivated AgentDetailPanel
      const agentTableToggle = agentTranscript.locator('.md-table-toggle').first();
      if ((await agentTableToggle.count()) > 0) {
        await agentTableToggle.click({ force: true });
        await scheduler.wait(250);
      }
      const widenedClass = await agentTranscript.locator('.table-node-wrapper').first().evaluate((el) => el.classList.contains('md-table-wide'));
      report['agentDetailKeepAlive'] = { agentBefore, agentAfter, widenedClass };
      expect(agentAfter.atMoved, 'Reactivated AgentDetailPanel must still scroll cleanly').toBeGreaterThan(100);
      expect(agentAfter.codebars, 'Reactivated AgentDetailPanel must keep code/table scrollbars').toBeGreaterThan(0);

      report['suite3SoftFailures'] = suite3SoftFailures;
      expect(suite3SoftFailures, `Suite 3 failures: ${suite3SoftFailures.join(' | ')}`).toEqual([]);
      errors.assertClean('suite3-final');
      } finally {
        report['suite3SoftFailures'] = report['suite3SoftFailures'] ?? suite3SoftFailures;
        report['errors'] = errors.snapshot();
        await saveReport('suite3-search-markdown-agent', report);
      }
    });
  });
});

it('Chaos Suite 4: Endurance leak check across 10 full cycles (Changes + FilePreview + Ctrl+F + session switch)', async () => {
  await withSession(current, async (session) => {
    const baseFiles: Record<string, string> = {};
    for (let i = 1; i <= 6; i++) {
      baseFiles[`src/endure-${i}.ts`] = makeStandardTs(i, 180, 'before');
    }
    await createGitRepository(session.home.workspace, { files: baseFiles });
    for (let i = 1; i <= 6; i++) {
      await writeFile(join(session.home.workspace, `src/endure-${i}.ts`), makeStandardTs(i, 180, 'after'));
    }
    const imgDir = join(session.home.workspace, 'endure-imgs');
    await mkdir(imgDir, { recursive: true });
    await writeFile(join(imgDir, 'e-big.png'), makeSolidUncompressedPng(2048, 1920, [50, 170, 220]));

    const sidA = (await session.server.createSession({ title: 'Endurance Session A' })).id;
    for (let t = 1; t <= 12; t++) {
      const imgMd = t === 12 ? '\n\n![endure-img](endure-imgs/e-big.png)' : '';
      await appendTurn(
        session,
        sidA,
        `Endurance turn ${t}`,
        `### Endurance Section ${t}\n\nSearching token ENDURE_HIT_${t} and ENDURE_COMMON_TOKEN.${imgMd}\n\n\`\`\`ts\nexport const endure_${t} = "ENDURE_COMMON_TOKEN";\n\`\`\``,
      );
    }
    const sidB = await seed(session, 'Endurance Session B', 'ENDURANCE_B_READY');
    await session.server.restart();

    const samples: Array<{ cycle: number | 'home'; heapUsedMiB: number | null; domNodes: number; activeBlobUrls: number }> = [];

    await withChaosRenderer(session, async (ctx) => {
      const { page, errors, mod } = ctx;
      const panel = page.getByRole('complementary', { name: 'Detail panel' });
      try {
      await page.locator(`[data-session-id="${sidA}"] .t`).click();
      await page.getByText('Endurance Section 12', { exact: true }).last().waitFor();
      await scheduler.wait(500);

      for (let cycle = 1; cycle <= 10; cycle++) {
        // 1. Open Changes -> scroll
        await input(page).click();
        await page.keyboard.press(`${mod}+Shift+G`);
        await panel.locator('.cp-list').first().waitFor({ state: 'visible' });
        await panel.locator('.cfc[data-path]').first().waitFor({ state: 'visible' });
        await panel.locator('.cp-list').evaluate((el) => {
          el.scrollTop = 1200;
        });
        await scheduler.wait(120);
        await panel.locator('.cp-list').evaluate((el) => {
          el.scrollTop = 0;
        });

        // 2. Open FilePreview -> scroll -> close FilePreview tab & close Changes tab
        const firstCard = panel.locator('.cfc[data-path="src/endure-1.ts"]');
        await firstCard.scrollIntoViewIfNeeded();
        await firstCard.getByRole('button', { name: 'Open in a tab', exact: true }).click();
        await panel.locator('.fp-code .hl-code .hl-row').first().waitFor({ state: 'visible' });
        await panel.locator('.fp-body').evaluate((el) => {
          el.scrollTop = 800;
        });
        await scheduler.wait(100);
        // Close FilePreview tab
        await panel.locator('.ptb-tab.on .ptb-x').click();
        await scheduler.wait(100);
        // Close Changes tab if still open
        if ((await panel.locator('.ptb-tab.on .ptb-x').count()) > 0) {
          await panel.locator('.ptb-tab.on .ptb-x').click();
          await scheduler.wait(100);
        }

        // 3. Ctrl+F search -> jump 5x -> Escape
        await input(page).click();
        await page.keyboard.press(`${mod}+f`);
        const searchInput = page.locator('.tsearch-input');
        await searchInput.waitFor({ state: 'visible' });
        await searchInput.fill('ENDURE_COMMON_TOKEN');
        await page.locator('.tsearch-foot-wrap.open .tsearch-count').waitFor({ state: 'visible' });
        for (let j = 0; j < 5; j++) {
          await page.keyboard.press('Enter');
          await scheduler.wait(80);
        }
        await page.keyboard.press('Escape');
        await page.locator('.tsearch').waitFor({ state: 'hidden' });

        // 4. Switch session B -> back to session A
        await page.locator(`[data-session-id="${sidB}"] .t`).click();
        await page.getByText('ENDURANCE_B_READY', { exact: true }).last().waitFor();
        await page.locator(`[data-session-id="${sidA}"] .t`).click();
        await page.getByText('Endurance Section 12', { exact: true }).last().waitFor();
        await scheduler.wait(300);

        if (cycle === 2 || cycle === 6 || cycle === 10) {
          const metrics = await ctx.collectHeapAndDom();
          samples.push({ cycle, ...metrics });
        }
        errors.assertClean(`suite4-cycle-${cycle}`);
      }

      // Navigate to Home and check final leak state
      await page.locator('.btn-new-chat').click();
      await waitForFeedback(input(page));
      await scheduler.wait(700);
      const homeMetrics = await ctx.collectHeapAndDom();
      samples.push({ cycle: 'home', ...homeMetrics });

      const c2 = samples.find((s) => s.cycle === 2)!;
      const c6 = samples.find((s) => s.cycle === 6)!;
      const c10 = samples.find((s) => s.cycle === 10)!;
      const heapDeltaMiB =
        c2.heapUsedMiB !== null && c10.heapUsedMiB !== null
          ? Math.round((c10.heapUsedMiB - c2.heapUsedMiB) * 100) / 100
          : null;
      const domDelta = c10.domNodes - c2.domNodes;

      await saveReport('suite4-endurance', {
        surface: SURFACE,
        samples,
        c2,
        c6,
        c10,
        homeMetrics,
        heapDeltaMiB,
        domDelta,
        blobTotals: await ctx.blobStats(),
        errors: errors.snapshot(),
      });

      expect(homeMetrics.activeBlobUrls, 'Zero active blob URLs on Home after 10 endurance cycles').toBe(0);
      expect(c10.domNodes, `DOM node count should not leak monotonically (c2=${c2.domNodes}, c6=${c6.domNodes}, c10=${c10.domNodes})`).toBeLessThanOrEqual(
        Math.round(c2.domNodes * 1.5) + 400,
      );
      if (heapDeltaMiB !== null) {
        expect(heapDeltaMiB, `JS heap should not grow monotonically by >= 80 MiB across 8 cycles (c2=${c2.heapUsedMiB}, c6=${c6.heapUsedMiB}, c10=${c10.heapUsedMiB})`).toBeLessThan(80);
      }
      errors.assertClean('suite4-final');
      } finally {
        await saveReport('suite4-endurance-final', {
          surface: SURFACE,
          samples,
          blobTotals: await ctx.blobStats().catch(() => null),
          errors: errors.snapshot(),
        });
      }
    });
  });
});
