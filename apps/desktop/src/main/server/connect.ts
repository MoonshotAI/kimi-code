import { readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import { app } from 'electron';
import { getMainWindow, type MainWindow } from '../window/window-registry';
import { resolveKimiHome } from '@moonshot-ai/agent-core-v2/app/bootstrap/bootstrap';
import { serverTokenPath } from '@moonshot-ai/kap-server/server-token';

import { startDesktopServer, type DesktopServerHandle } from './embedded-server';
import { reserveLoopbackPort } from './loopback-port';
import { desktopServerSecret, setEmbeddedServerOrigin, setEmbeddedServerStarting } from './server-auth';
import { startShellEnvProbe } from '../system/shell-env';
import { setServerRegionSource } from './region';
import { rendererUrl, rendererDevBase } from '../app/protocol';
import { isLinuxNativeTitleBar, isOnboarded, isVibrancyEnabled } from '../app/ui-state';
import { resolveConnectTarget } from './connect-target';
import { dataUrl, errorHtml, updateTimeoutHtml, waitingHtml } from '../app/screens';
import { diagnosticRoots, log, logStartup, redactUrlForLog } from '../diagnostics/log';
import { trackDesktopEvent } from '../diagnostics/track';
import { restoreRemoteControlOnStartup } from './remote-control-restore';
import { continueSessionsAfterRestart } from './session-continue';
import { resolvePrPreviewRendererDistRoot } from '../release/pr-preview-runtime';
import { IPC } from '../ipc/ipc-channels';
import type { StartupConnectResultEvent } from '../diagnostics/telemetry-events';
import { resolveEngineProcessMode, type EngineProcessMode } from './engine-mode';
import { wireBrowserPolicyEnforcement } from '../browser/browser-policy-enforcement';

let externalBrowserPolicyInitialized = false;
let serverHandle: DesktopServerHandle | null = null;
let closingServerHandle: DesktopServerHandle | null = null;
let serverInitialization: Promise<DesktopServerHandle | null> | null = null;
let serverCloseRequested = false;
let serverClosePromise: Promise<void> | null = null;

let consecutiveConnectFailures = 0;

type ConnectFailureStage = 'server_start' | 'load_url';

type ConnectFailurePhase = NonNullable<StartupConnectResultEvent['failure_phase']>;

let connectQueue: Promise<void> = Promise.resolve();

export function rendererDistRoot(): string {
  const previewDist = resolvePrPreviewRendererDistRoot();
  if (previewDist !== null) return previewDist;
  return app.isPackaged
    ? join(process.resourcesPath, 'desktop-dist')
    : join(app.getAppPath(), 'desktop-dist');
}

const WEB_ASSETS_WAIT_INTERVAL_MS = 2_000;
const WEB_ASSETS_WAIT_TIMEOUT_MS = 5 * 60 * 1000;

type WebAssetsWaitOutcome = 'appeared' | 'timeout' | 'aborted';

async function webAssetsReady(): Promise<boolean> {
  try {
    return (await stat(join(rendererDistRoot(), 'index.html'))).isFile();
  } catch {
    return false;
  }
}

async function waitForWebAssets(win: MainWindow): Promise<WebAssetsWaitOutcome> {
  if (await webAssetsReady()) return 'appeared';
  const startedAt = Date.now();
  log.warn('[kimi-desktop] web assets missing — waiting for the update installation to finish');
  logStartup('web-assets-wait');
  if (!win.isDestroyed()) {
    await win.loadURL(dataUrl(waitingHtml())).catch(() => {});
  }
  const finish = (outcome: WebAssetsWaitOutcome): WebAssetsWaitOutcome => {
    trackDesktopEvent('startup_web_assets_wait', { outcome, waited_ms: Date.now() - startedAt });
    return outcome;
  };
  while (Date.now() - startedAt < WEB_ASSETS_WAIT_TIMEOUT_MS) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, WEB_ASSETS_WAIT_INTERVAL_MS);
    });
    if (serverCloseRequested || win.isDestroyed()) return finish('aborted');
    if (await webAssetsReady()) {
      log.info('[kimi-desktop] web assets in place — continuing startup');
      return finish('appeared');
    }
  }
  return finish('timeout');
}

export function embeddedServerOrigin(): string | null {
  return serverHandle?.origin ?? null;
}

export function recoverServerHosts(): void {
  serverHandle?.recoverHosts();
}

export function readServerToken(): string | undefined {
  try {
    const token = readFileSync(serverTokenPath(resolveKimiHome()), 'utf-8').trim();
    return token.length > 0 ? token : undefined;
  } catch {
    return undefined;
  }
}

export function closeServerHandle(): Promise<void> {
  serverCloseRequested = true;
  return (serverClosePromise ??= (async () => {
    try {
      await serverInitialization;
    } catch {}
    const handle = serverHandle;
    serverHandle = null;
    closingServerHandle = handle;
    await handle?.close();
  })());
}

export function killServerChildProcessesSync(): void {
  (serverHandle ?? closingServerHandle)?.killChildProcessesSync();
}

export function shutdownServerTelemetry(): Promise<void> | null {
  if (serverHandle !== null) return serverHandle.shutdownTelemetry();
  const initialization = serverInitialization;
  if (initialization === null) return null;
  return (async () => {
    const handle = await Promise.race([
      initialization,
      new Promise<null>((resolve) => {
        const timer = setTimeout(() => resolve(null), 2_000);
        timer.unref?.();
      }),
    ]);
    await handle?.shutdownTelemetry();
  })();
}

function showEngineFailure(message: string): void {
  const win = getMainWindow();
  if (win === null || win.isDestroyed()) return;
  void win.loadURL(dataUrl(errorHtml(message, diagnosticRoots()))).catch((error: unknown) => {
    log.error('[kimi-desktop] engine failure screen load failed', error);
  });
}

async function closeStoppedEngine(handle: DesktopServerHandle): Promise<void> {
  try {
    await handle.close();
  } catch (error) {
    log.error('[kimi-desktop] failed to clean up the stopped engine', error);
  }
}

function restoreRemoteControl(origin: string, token: string | undefined, win: MainWindow | null): void {
  void restoreRemoteControlOnStartup(origin, token, fetch, () => {
    if (win !== null && !win.isDestroyed()) win.webContents.send(IPC.remoteControlRestoreFinished);
  });
}

function followEngine(handle: DesktopServerHandle): void {
  let origin = handle.origin;
  handle.onDidRestart((next) => {
    if (serverHandle !== handle) return;
    setEmbeddedServerOrigin(next);
    const win = getMainWindow();
    if (next === origin) {
      log.info(`[kimi-desktop] engine restarted on ${redactUrlForLog(next)}`);
      restoreRemoteControl(next, desktopServerSecret(), win);
      return;
    }
    log.info(`[kimi-desktop] engine restarted on a new address ${redactUrlForLog(next)}; reloading the window`);
    origin = next;
    if (win !== null && !win.isDestroyed()) void connect(win);
  });
  handle.onDidFail((failure) => {
    if (serverHandle !== handle) return;
    serverHandle = null;
    setEmbeddedServerOrigin(undefined);
    log.error(`[kimi-desktop] engine stopped: ${failure.message}`);
    void closeStoppedEngine(handle);
    showEngineFailure(failure.message);
  });
}

let serverStall: { readonly afterMs: number; readonly show: (win: MainWindow) => void } | undefined;

export function showWhenServerStalls(afterMs: number, show: (win: MainWindow) => void): void {
  serverStall = { afterMs, show };
}

let pendingConnects = 0;
let rendererLoaded = false;
let rendererSettledListener: () => void = () => {};

export function isRendererSettled(): boolean {
  return rendererLoaded && pendingConnects === 0;
}

export function onRendererSettled(listener: () => void): void {
  rendererSettledListener = listener;
}

export function connect(win: MainWindow): Promise<void> {
  if (serverCloseRequested) return serverClosePromise ?? Promise.resolve();
  pendingConnects += 1;
  const run = connectQueue.then(() => connectOnce(win)).finally(() => {
    pendingConnects -= 1;
    if (isRendererSettled()) rendererSettledListener();
  });
  connectQueue = run.catch(() => {});
  return run;
}

let serverReachable: Promise<void> = Promise.resolve();

export function whenServerReachable(): Promise<void> {
  return serverReachable;
}

function isPortTaken(error: unknown): boolean {
  return (
    (error as NodeJS.ErrnoException | null)?.code === 'EADDRINUSE' ||
    (error instanceof Error && /eaddrinuse/i.test(error.message))
  );
}

type RendererLoadResult = { ok: true; durationMs: number } | { ok: false; durationMs: number; error: unknown };

interface RendererLoad {
  readonly url: string;
  readonly settled: Promise<RendererLoadResult>;
}

function startRendererLoad(win: MainWindow, url: string): RendererLoad {
  const startedAt = Date.now();
  logStartup('load-url', `url=${redactUrlForLog(url)}`);
  return {
    url,
    settled: loadRenderer(win, url).then(
      () => ({ ok: true as const, durationMs: Date.now() - startedAt }),
      (error: unknown) => ({ ok: false as const, durationMs: Date.now() - startedAt, error }),
    ),
  };
}

function showsRendererOf(win: MainWindow, targetUrl: string): boolean {
  const currentUrl = win.webContents.getURL();
  try {
    const current = new URL(currentUrl);
    const target = new URL(targetUrl);
    return current.protocol === target.protocol && current.host === target.host;
  } catch {
    return isSameNavigationUrl(currentUrl, targetUrl);
  }
}

function isStartupPageAbort(error: unknown): boolean {
  return error instanceof Error && error.message.includes('(-3)') && error.message.includes("loading 'data:");
}

function isAbortedNavigation(error: unknown): boolean {
  return error instanceof Error && error.message.includes('(-3)');
}

function isSameNavigationUrl(currentUrl: string, targetUrl: string): boolean {
  return currentUrl.split('#')[0] === targetUrl.split('#')[0];
}

async function loadRenderer(win: MainWindow, targetUrl: string): Promise<void> {
  let rendererFinished = false;
  const onDidFinishLoad = (): void => {
    if (isSameNavigationUrl(win.webContents.getURL(), targetUrl)) rendererFinished = true;
  };
  win.webContents.on('did-finish-load', onDidFinishLoad);
  try {
    await win.loadURL(targetUrl);
  } catch (error) {
    if (!rendererFinished || !isSameNavigationUrl(win.webContents.getURL(), targetUrl) || !isStartupPageAbort(error)) throw error;
    log.info('[kimi-desktop] renderer loaded after superseding the startup page');
  } finally {
    win.webContents.removeListener('did-finish-load', onDidFinishLoad);
  }
}

async function connectOnce(win: MainWindow): Promise<void> {
  if (serverCloseRequested) return;
  rendererLoaded = false;
  let failureStage: ConnectFailureStage = 'load_url';
  let engineProcess: EngineProcessMode | undefined;
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    let origin: string;
    let token: string | undefined;
    const devBase = app.isPackaged ? undefined : rendererDevBase(process.env['KIMI_RENDERER_DEV_URL']);
    const early: { load: RendererLoad | null; port: number | undefined; stalled: boolean; markReachable: () => void } = {
      load: null,
      port: undefined,
      stalled: false,
      markReachable: () => {},
    };
    const loadEarly = async (): Promise<void> => {
      const port = await reserveLoopbackPort().catch(() => undefined);
      if (port === undefined || serverCloseRequested || win.isDestroyed()) return;
      serverReachable = new Promise((resolve) => {
        early.markReachable = resolve;
      });
      const reservedOrigin = `http://127.0.0.1:${port}`;
      setEmbeddedServerStarting(true);
      setEmbeddedServerOrigin(reservedOrigin);
      early.port = port;
      early.load = startRendererLoad(
        win,
        rendererUrl(reservedOrigin, undefined, devBase, isOnboarded(), isVibrancyEnabled(), true, isLinuxNativeTitleBar()),
      );
      const stall = serverStall;
      if (stall !== undefined) {
        stallTimer = setTimeout(() => {
          early.stalled = true;
          stall.show(win);
        }, stall.afterMs);
      }
    };
    const externalConfigured = resolveConnectTarget(process.env['KIMI_SERVER_URL'], () => undefined).external;
    if (serverHandle === null && !externalConfigured && (!app.isPackaged || (await webAssetsReady()))) await loadEarly();
    const shellEnvWaitStartedAt = Date.now();
    await startShellEnvProbe();
    logStartup('shell-env-ready', `waited=${Date.now() - shellEnvWaitStartedAt}ms`);
    const target = resolveConnectTarget(process.env['KIMI_SERVER_URL'], readServerToken);
    if (!target.external) engineProcess = serverHandle?.engineProcess ?? resolveEngineProcessMode();
    const urlFor = (serverOrigin: string): string =>
      rendererUrl(serverOrigin, token, devBase, isOnboarded(), isVibrancyEnabled(), !target.external, isLinuxNativeTitleBar());
    if (target.external) {
      if (!externalBrowserPolicyInitialized) {
        externalBrowserPolicyInitialized = true;
        const { wireStandaloneManagedBrowserPolicy } = await import('../browser/browser-policy-standalone');
        wireStandaloneManagedBrowserPolicy();
        wireBrowserPolicyEnforcement();
      }
      ({ origin, token } = target);
      if (early.load !== null) {
        clearTimeout(stallTimer);
        setEmbeddedServerOrigin(undefined);
        setEmbeddedServerStarting(false);
        serverReachable = Promise.resolve();
      }
      log.info(`[kimi-desktop] connected to external server ${redactUrlForLog(origin)}`);
    } else {
      let activeHandle = serverHandle;
      if (activeHandle === null) {
        failureStage = 'server_start';
        if (app.isPackaged) {
          const waitOutcome = await waitForWebAssets(win);
          if (serverCloseRequested) return;
          if (waitOutcome === 'aborted') return;
          if (waitOutcome === 'timeout') {
            consecutiveConnectFailures += 1;
            trackDesktopEvent('startup_connect_result', {
              ok: false,
              failure_phase: 'timeout',
              retry_count: consecutiveConnectFailures,
              error_class: 'WebAssetsWaitTimeout',
              ...(engineProcess === undefined ? {} : { engine_process: engineProcess }),
            });
            log.error('[kimi-desktop] timed out waiting for web assets');
            if (!win.isDestroyed()) {
              trackDesktopEvent('startup_failure_screen_shown', {});
              await win.loadURL(dataUrl(updateTimeoutHtml(diagnosticRoots()))).catch((error: unknown) => {
                log.error('[kimi-desktop] startup failure screen load failed', error);
              });
            }
            return;
          }
        }
        if (early.load === null) await loadEarly();
        if (serverCloseRequested) return;
        const reservedPort = early.port;
        const initialization = (async (): Promise<DesktopServerHandle | null> => {
          if (serverCloseRequested) return null;
          const assetsReady = await webAssetsReady();
          if (devBase !== undefined && !assetsReady) {
            log.warn(
              '[kimi-desktop] dev mode: desktop-dist web assets not found; Remote Control links will 404. Run `pnpm --filter kimi-code-app run build:renderer` once to build them.',
            );
          }
          const serverStartedAt = Date.now();
          logStartup('server-start');
          const start = (port: number | undefined): Promise<DesktopServerHandle> =>
            startDesktopServer({
              webAssetsDir: devBase === undefined || assetsReady ? rendererDistRoot() : undefined,
              extraCorsOrigins: devBase === undefined ? [] : [new URL(devBase).origin],
              ...(port === undefined ? {} : { port }),
            });
          let handle: DesktopServerHandle;
          try {
            handle = await start(reservedPort);
          } catch (error) {
            if (reservedPort === undefined || !isPortTaken(error)) throw error;
            log.warn(`[kimi-desktop] reserved port ${reservedPort} was taken before the server could bind; using another`);
            handle = await start(undefined);
          }
          logStartup('server-ready', `took=${Date.now() - serverStartedAt}ms`);
          serverHandle = handle;
          followEngine(handle);
          return handle;
        })();
        serverInitialization = initialization;
        try {
          const handle = await initialization;
          if (handle === null || serverCloseRequested) return;
          activeHandle = handle;
        } finally {
          if (serverInitialization === initialization) serverInitialization = null;
        }
        clearTimeout(stallTimer);
        failureStage = 'load_url';
        log.info(`[kimi-desktop] connected to ${activeHandle.origin}`);
        setEmbeddedServerOrigin(activeHandle.origin);
        setEmbeddedServerStarting(false);
        early.markReachable();
        void continueSessionsAfterRestart(activeHandle.origin, desktopServerSecret());
      } else {
        log.info(`[kimi-desktop] reusing embedded server ${activeHandle.origin}`);
      }
      ({ origin } = activeHandle);
      setEmbeddedServerOrigin(origin);
    }
    if (!win.isDestroyed()) {
      const serverToken = target.external ? token : desktopServerSecret();
      setServerRegionSource(origin, serverToken);
      restoreRemoteControl(origin, serverToken, win);
      const url = urlFor(origin);
      const loadStartedAt = Date.now();
      if (target.external) {
        logStartup('load-url', `url=${redactUrlForLog(url)}`);
        await loadRenderer(win, url);
      } else {
        let result = early.load !== null && early.load.url === url ? await early.load.settled : null;
        const replaced = result !== null && (early.stalled || (result.ok ? !showsRendererOf(win, url) : isAbortedNavigation(result.error)));
        if (result === null || replaced) {
          if (win.isDestroyed()) return;
          result = await startRendererLoad(win, url).settled;
        }
        if (result.ok) {
          trackDesktopEvent('embedded_renderer_load_result', { ok: true, duration_ms: result.durationMs });
        } else {
          trackDesktopEvent('embedded_renderer_load_result', {
            ok: false,
            duration_ms: result.durationMs,
            error_class: result.error instanceof Error ? result.error.name : 'unknown',
          });
          throw result.error;
        }
      }
      logStartup('load-url-done', `took=${Date.now() - loadStartedAt}ms`);
      rendererLoaded = true;
      consecutiveConnectFailures = 0;
      trackDesktopEvent('startup_connect_result', { ok: true, ...(engineProcess === undefined ? {} : { engine_process: engineProcess }) });
    }
  } catch (error) {
    consecutiveConnectFailures += 1;
    const message = error instanceof Error ? error.message : String(error);
    const normalized = message.replace(/'[^']*'|"[^"]*"|https?:\/\/\S+/g, ' ').toLowerCase();
    let failurePhase: ConnectFailurePhase = failureStage === 'server_start' ? 'spawn' : 'handshake';
    if (/401|unauthorized|token/.test(normalized)) failurePhase = 'auth';
    else if (/err_timed_out|timeout|etimedout/.test(normalized)) failurePhase = 'timeout';
    else if (failureStage === 'server_start' && /eaddrinuse|port/.test(normalized)) failurePhase = 'port';
    trackDesktopEvent('startup_connect_result', {
      ok: false,
      failure_phase: failurePhase,
      retry_count: consecutiveConnectFailures,
      error_class: error instanceof Error ? error.name : 'unknown',
      ...(engineProcess === undefined ? {} : { engine_process: engineProcess }),
    });
    log.error(`[kimi-desktop] connect failed (stage=${failureStage}): ${message}`);
    logStartup('connect-failed', `stage=${failureStage}`);
    if (!win.isDestroyed()) {
      trackDesktopEvent('startup_failure_screen_shown', {});
      await win.loadURL(dataUrl(errorHtml(message, diagnosticRoots()))).catch((error: unknown) => {
        log.error('[kimi-desktop] startup failure screen load failed', error);
      });
    }
  } finally {
    clearTimeout(stallTimer);
  }
}
