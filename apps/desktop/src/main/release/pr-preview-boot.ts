import { createRequire, Module } from 'node:module';
import { delimiter, join } from 'node:path';
import { app, BaseWindow, dialog, ipcMain, Menu, MenuItem, type MessageBoxOptions, type WebContents } from 'electron';
import { acquireSingleInstanceLock } from '../app/single-instance';
import { scheduleDesktopRelaunch } from '../app/relaunch';
import { log } from '../diagnostics/log';
import { IPC } from '../ipc/ipc-channels';
import { isPrPreviewChannelEnabled } from './release-channel';
import {
  EXTRA_PR_PREVIEW_WINDOW_ENV,
  extraPrPreviewWindowTitle,
  parseExtraPrPreviewWindowPayload,
} from './pr-preview-extra-window';
import {
  getPrPreviewRuntimeContext,
  setPrPreviewRuntimeContext,
  type PrPreviewRuntimeContext,
} from './pr-preview-runtime';
import {
  buildRollbackNotice,
  checkBundleCompatibility,
  MAX_BOOT_FAILURES_BEFORE_ROLLBACK,
  prPreviewBundleDir,
  readBundleManifestSync,
  readPersistedPrPreviewState,
  writePersistedPrPreviewState,
} from './pr-preview-state';
import type { HostCompatFingerprint, PrPreviewActiveInfo, PrPreviewRollbackNotice } from '../../shared/pr-preview';

interface ModuleInternal {
  _initPaths?: () => void;
}

interface PendingRollbackLog {
  notice: PrPreviewRollbackNotice;
  bootFailures: number;
}

interface BootOutcomeLogger {
  info: (message: string) => void;
  warn: (message: string) => void;
}

const patchedMenus = new WeakSet<Menu>();
let menuHookInstalled = false;
let dockMenuHookInstalled = false;
let pendingRollbackLog: PendingRollbackLog | undefined;

function rollBackPrPreview(userDataDir: string, notice: PrPreviewRollbackNotice, bootFailures: number): void {
  writePersistedPrPreviewState(userDataDir, {
    schemaVersion: 1,
    active: null,
    bootFailures: 0,
    lastRollback: notice,
  });
  pendingRollbackLog = { notice, bootFailures };
}

function injectHostNodeModulesPath(hostAppPath: string): void {
  const hostNodeModules = join(hostAppPath, 'node_modules');
  const mod = Module as unknown as ModuleInternal;
  if (typeof mod._initPaths !== 'function') return;
  const previousNodePath = process.env['NODE_PATH'];
  process.env['NODE_PATH'] = previousNodePath
    ? `${hostNodeModules}${delimiter}${previousNodePath}`
    : hostNodeModules;
  try {
    mod._initPaths();
  } finally {
    if (previousNodePath === undefined) {
      delete process.env['NODE_PATH'];
    } else {
      process.env['NODE_PATH'] = previousNodePath;
    }
  }
}

function resetPrPreviewAndRelaunch(userDataDir: string): void {
  const current = readPersistedPrPreviewState(userDataDir);
  writePersistedPrPreviewState(userDataDir, {
    ...current,
    active: null,
    bootFailures: 0,
    lastBootError: undefined,
  });
  scheduleDesktopRelaunch();
}

async function confirmFallbackPrPreviewExit(userDataDir: string): Promise<void> {
  const isZh = app.getLocale().toLowerCase().startsWith('zh');
  const options: MessageBoxOptions = {
    type: 'warning',
    message: isZh ? '退出 PR 预览并重启？' : 'Exit PR preview and restart?',
    detail: isZh
      ? '将退出当前 PR 预览并重启，未完成的任务可能会被中断。'
      : 'This will exit the current PR preview and restart the app. Unfinished tasks may be interrupted.',
    buttons: isZh ? ['取消', '退出并重启'] : ['Cancel', 'Exit & Restart'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const win = BaseWindow.getAllWindows().find((candidate) => !candidate.isDestroyed());
  const { response } = win === undefined
    ? await dialog.showMessageBox(options)
    : await dialog.showMessageBox(win, options);
  if (response === 1) resetPrPreviewAndRelaunch(userDataDir);
}

function exitPrPreviewFromHostMenu(userDataDir: string): void {
  const requestExit = getPrPreviewRuntimeContext()?.requestExit;
  if (requestExit === undefined) {
    void confirmFallbackPrPreviewExit(userDataDir).catch(() => {});
    return;
  }
  void requestExit()
    .then((result) => {
      if (typeof result === 'object' && result !== null && (result as { status?: unknown }).status === 'unavailable') {
        return confirmFallbackPrPreviewExit(userDataDir);
      }
    })
    .catch(() => {});
}

function escapeMenuLabel(active: PrPreviewActiveInfo): string {
  const isZh = app.getLocale().toLowerCase().startsWith('zh');
  return isZh
    ? `PR #${active.pr} (${active.shortSha}) — 退出 PR 预览并重启`
    : `PR #${active.pr} (${active.shortSha}) — Exit PR Preview & Restart`;
}

function installHostEscapeMenu(userDataDir: string, active: PrPreviewActiveInfo): void {
  if (!menuHookInstalled) {
    menuHookInstalled = true;
    const originalSetApplicationMenu = Menu.setApplicationMenu.bind(Menu);
    Menu.setApplicationMenu = (menu: Menu | null): void => {
      if (menu !== null && !patchedMenus.has(menu) && getPrPreviewRuntimeContext() !== null) {
        patchedMenus.add(menu);
        const targetTopItem = menu.items.at(-1) ?? menu.items[0];
        if (targetTopItem?.submenu !== undefined) {
          targetTopItem.submenu.append(new MenuItem({ type: 'separator' }));
          targetTopItem.submenu.append(
            new MenuItem({
              id: 'host-exit-pr-preview',
              label: escapeMenuLabel(active),
              click: () => exitPrPreviewFromHostMenu(userDataDir),
            }),
          );
        }
      }
      originalSetApplicationMenu(menu);
    };
  }

  if (process.platform === 'darwin') {
    void app.whenReady().then(() => {
      if (getPrPreviewRuntimeContext() === null || app.dock === undefined) return;
      if (!dockMenuHookInstalled) {
        dockMenuHookInstalled = true;
        const originalSetDockMenu = app.dock.setMenu.bind(app.dock);
        app.dock.setMenu = (menu: Menu): void => {
          if (!patchedMenus.has(menu) && getPrPreviewRuntimeContext() !== null) {
            patchedMenus.add(menu);
            if (menu.items.length > 0) {
              menu.append(new MenuItem({ type: 'separator' }));
            }
            menu.append(
              new MenuItem({
                id: 'host-exit-pr-preview',
                label: escapeMenuLabel(active),
                click: () => exitPrPreviewFromHostMenu(userDataDir),
              }),
            );
          }
          originalSetDockMenu(menu);
        };
      }
      app.dock.setMenu(Menu.buildFromTemplate([]));
    });
  }
}

function installBootWatchdog(userDataDir: string): void {
  let healthy = false;

  ipcMain.on(IPC.startupMilestone, (event) => {
    if (healthy) return;
    const mainFrame = event.senderFrame;
    if (mainFrame !== null && mainFrame === event.sender.mainFrame) {
      healthy = true;
      try {
        const current = readPersistedPrPreviewState(userDataDir);
        if (current.bootFailures !== 0 || current.lastBootError !== undefined) {
          writePersistedPrPreviewState(userDataDir, {
            ...current,
            bootFailures: 0,
            lastBootError: undefined,
          });
        }
      } catch {}
    }
  });

  process.on('uncaughtException', (error) => {
    if (healthy) return;
    try {
      const current = readPersistedPrPreviewState(userDataDir);
      writePersistedPrPreviewState(userDataDir, {
        ...current,
        lastBootError: error instanceof Error ? error.message : String(error),
      });
    } catch {}
  });
}

export interface BootPrPreviewDeps {
  userDataDir?: string;
  argv?: readonly string[];
  env?: NodeJS.ProcessEnv;
  hostVersion?: string;
  isPackaged?: boolean;
  hostAppPath?: string;
  hostResourcesPath?: string;
  hostCompat?: HostCompatFingerprint;
  platform?: NodeJS.Platform;
  arch?: string;
  loadBundleMain?: (bundleMainPath: string) => void;
  installHooks?: (userDataDir: string, active: PrPreviewActiveInfo) => void;
  acquireSingleInstanceLock?: () => boolean;
}

export interface BootExtraPrPreviewDeps {
  env?: NodeJS.ProcessEnv;
  hostVersion?: string;
  hostAppPath?: string;
  hostResourcesPath?: string;
  hostCompat?: HostCompatFingerprint;
  platform?: NodeJS.Platform;
  arch?: string;
  loadBundleMain?: (bundleMainPath: string) => void;
  installHooks?: (active: PrPreviewActiveInfo) => void;
  quitApp?: (exitCode: number) => void;
}

function activateBundleRuntimeContext(context: PrPreviewRuntimeContext, env: NodeJS.ProcessEnv): void {
  setPrPreviewRuntimeContext(context);
  delete env['KIMI_RENDERER_DEV_URL'];
  delete env['KIMI_DESKTOP_RENDERER_URL'];
  injectHostNodeModulesPath(context.hostAppPath);
}

function defaultLoadBundleMain(entryPath: string): void {
  const bundleRequire = createRequire(entryPath);
  bundleRequire(entryPath);
}

function installExtraWindowHooks(active: PrPreviewActiveInfo): void {
  const title = extraPrPreviewWindowTitle(active);
  const hookedWindows = new WeakSet<BaseWindow>();
  let quitting = false;
  app.on('before-quit', () => {
    quitting = true;
  });
  const applyTitleAndClose = (contents: WebContents): void => {
    if (!contents.getURL().startsWith('app://renderer/index.html')) return;
    for (const win of BaseWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      if (!win.contentView.children.some((child) => 'webContents' in child && child.webContents === contents)) continue;
      win.setTitle(title);
      if (!hookedWindows.has(win)) {
        hookedWindows.add(win);
        win.on('close', (event) => {
          if (quitting) return;
          event.preventDefault();
          quitting = true;
          app.quit();
        });
        win.once('closed', () => {
          if (quitting) return;
          quitting = true;
          app.quit();
        });
      }
      return;
    }
  };
  app.on('web-contents-created', (_event, contents) => {
    contents.on('page-title-updated', (event) => {
      if (!contents.getURL().startsWith('app://renderer/index.html')) return;
      event.preventDefault();
      applyTitleAndClose(contents);
    });
    contents.on('did-finish-load', () => applyTitleAndClose(contents));
  });
}

export function bootExtraPrPreviewWindow(deps: BootExtraPrPreviewDeps = {}): boolean {
  if (getPrPreviewRuntimeContext() !== null) {
    return false;
  }
  const env = deps.env ?? process.env;
  const payload = parseExtraPrPreviewWindowPayload(env[EXTRA_PR_PREVIEW_WINDOW_ENV]);
  if (payload === null) {
    return false;
  }

  const exitChild = deps.quitApp ?? ((code: number): void => app.exit(code));
  const hostVersion = deps.hostVersion ?? app.getVersion();
  const hostAppPath = deps.hostAppPath ?? app.getAppPath();
  const hostResourcesPath = deps.hostResourcesPath ?? process.resourcesPath;
  const hostCompat = deps.hostCompat ?? __KIMI_HOST_COMPAT__;

  app.setPath('userData', payload.userDataDir);
  const manifest = readBundleManifestSync(payload.bundleDir);
  const compat = manifest === null
    ? null
    : checkBundleCompatibility(payload.bundleDir, manifest, hostCompat, deps.platform, deps.arch);
  if (compat === null || !compat.ok) {
    log.error(`[pr-preview] additional preview bundle is unavailable or incompatible at ${payload.bundleDir}`);
    exitChild(1);
    return true;
  }

  const activeInfo: PrPreviewActiveInfo = {
    ...payload.active,
    nativeIncluded: compat.nativeIncluded,
    nativeFallback: compat.nativeFallback,
  };
  const runtimeContext: PrPreviewRuntimeContext = {
    bootstrapped: true,
    hostVersion,
    hostAppPath,
    hostResourcesPath,
    hostCompat,
    bundleDir: payload.bundleDir,
    nativeDir: compat.nativeDir,
    active: activeInfo,
    extraWindow: true,
  };

  activateBundleRuntimeContext(runtimeContext, env);
  delete env[EXTRA_PR_PREVIEW_WINDOW_ENV];
  app.relaunch = () => {};
  (deps.installHooks ?? installExtraWindowHooks)(activeInfo);

  try {
    (deps.loadBundleMain ?? defaultLoadBundleMain)(join(payload.bundleDir, 'out', 'main.cjs'));
    return true;
  } catch (error) {
    setPrPreviewRuntimeContext(undefined);
    log.error('[pr-preview] failed to load bundle main in additional preview window', error);
    exitChild(1);
    return true;
  }
}

export function bootActivePrPreview(deps: BootPrPreviewDeps = {}): boolean {
  if (getPrPreviewRuntimeContext() !== null) {
    return false;
  }

  const hostVersion = deps.hostVersion ?? app.getVersion();
  const isPackaged = deps.isPackaged ?? app.isPackaged;
  if (!isPrPreviewChannelEnabled(hostVersion, isPackaged)) {
    return false;
  }

  const userDataDir = deps.userDataDir ?? app.getPath('userData');
  const argv = deps.argv ?? process.argv;
  const env = deps.env ?? process.env;
  const persisted = readPersistedPrPreviewState(userDataDir);

  if (persisted.active === null) {
    return false;
  }

  if (argv.includes('--no-pr-preview') || env['KIMI_DISABLE_PR_PREVIEW'] === '1') {
    rollBackPrPreview(
      userDataDir,
      buildRollbackNotice(persisted.active, 'disabled-by-flag'),
      persisted.bootFailures,
    );
    return false;
  }

  const acquireLock = deps.acquireSingleInstanceLock ?? acquireSingleInstanceLock;
  if (isPackaged && !argv.includes('--screenshot-diagnostics') && !acquireLock()) {
    return false;
  }

  if (persisted.bootFailures >= MAX_BOOT_FAILURES_BEFORE_ROLLBACK) {
    rollBackPrPreview(
      userDataDir,
      buildRollbackNotice(persisted.active, 'crash-loop', persisted.lastBootError),
      persisted.bootFailures,
    );
    return false;
  }

  let bundleDir: string;
  try {
    bundleDir = prPreviewBundleDir(userDataDir, persisted.active.commitSha);
  } catch {
    rollBackPrPreview(userDataDir, buildRollbackNotice(persisted.active, 'missing-bundle'), persisted.bootFailures);
    return false;
  }

  const manifest = readBundleManifestSync(bundleDir);
  if (manifest === null) {
    rollBackPrPreview(userDataDir, buildRollbackNotice(persisted.active, 'missing-bundle'), persisted.bootFailures);
    return false;
  }

  const hostCompat = deps.hostCompat ?? __KIMI_HOST_COMPAT__;
  const compat = checkBundleCompatibility(bundleDir, manifest, hostCompat, deps.platform, deps.arch);
  if (!compat.ok) {
    rollBackPrPreview(
      userDataDir,
      buildRollbackNotice(persisted.active, 'incompatible-host', compat.detail ?? compat.message),
      persisted.bootFailures,
    );
    return false;
  }

  const activeInfo: PrPreviewActiveInfo = {
    ...persisted.active,
    nativeIncluded: compat.nativeIncluded,
    nativeFallback: compat.nativeFallback,
  };

  writePersistedPrPreviewState(userDataDir, {
    schemaVersion: 1,
    active: activeInfo,
    bootFailures: persisted.bootFailures + 1,
    ...(persisted.lastBootError !== undefined ? { lastBootError: persisted.lastBootError } : {}),
    lastRollback: persisted.lastRollback,
    ...(persisted.update !== undefined && persisted.update !== null ? { update: persisted.update } : {}),
  });

  const hostAppPath = deps.hostAppPath ?? app.getAppPath();
  const hostResourcesPath = deps.hostResourcesPath ?? process.resourcesPath;
  const runtimeContext: PrPreviewRuntimeContext = {
    bootstrapped: true,
    hostVersion,
    hostAppPath,
    hostResourcesPath,
    hostCompat,
    bundleDir,
    nativeDir: compat.nativeDir,
    active: activeInfo,
  };

  const previousDevRendererUrl = env['KIMI_RENDERER_DEV_URL'];
  activateBundleRuntimeContext(runtimeContext, env);

  if (deps.installHooks !== undefined) {
    deps.installHooks(userDataDir, activeInfo);
  } else {
    installHostEscapeMenu(userDataDir, activeInfo);
    installBootWatchdog(userDataDir);
  }

  const bundleMainPath = join(bundleDir, 'out', 'main.cjs');
  const loadMain = deps.loadBundleMain ?? defaultLoadBundleMain;

  try {
    loadMain(bundleMainPath);
    return true;
  } catch (error) {
    setPrPreviewRuntimeContext(undefined);
    if (previousDevRendererUrl !== undefined) {
      env['KIMI_RENDERER_DEV_URL'] = previousDevRendererUrl;
    }
    const detail = error instanceof Error ? error.message : String(error);
    rollBackPrPreview(userDataDir, buildRollbackNotice(activeInfo, 'boot-error', detail), persisted.bootFailures + 1);
    return false;
  }
}

export function logPrPreviewBootOutcome(logger: BootOutcomeLogger): void {
  const context = getPrPreviewRuntimeContext();
  if (context !== null) {
    logger.info(`[pr-preview] running PR #${context.active.pr} (${context.active.shortSha}) on host ${context.hostVersion}`);
    return;
  }
  const pending = pendingRollbackLog;
  pendingRollbackLog = undefined;
  if (pending === undefined) return;
  const { notice, bootFailures } = pending;
  const message = [
    `[pr-preview] rolled back PR #${notice.pr} (${notice.shortSha}) to the host build`,
    `reason=${notice.reason}`,
    `boot_failures=${bootFailures}`,
    ...(notice.detail === undefined ? [] : [`detail=${JSON.stringify(notice.detail)}`]),
  ].join(' ');
  if (notice.reason === 'disabled-by-flag') {
    logger.info(message);
  } else {
    logger.warn(message);
  }
}
