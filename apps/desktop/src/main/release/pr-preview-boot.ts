import { createRequire, Module } from 'node:module';
import { delimiter, join } from 'node:path';
import { app, ipcMain, Menu, MenuItem } from 'electron';
import { acquireSingleInstanceLock } from '../app/single-instance';
import { scheduleDesktopRelaunch } from '../app/relaunch';
import { IPC } from '../ipc/ipc-channels';
import { isCanaryChannelEnabled } from './release-channel';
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

function exitPrPreviewFromHostMenu(userDataDir: string): void {
  const requestExit = getPrPreviewRuntimeContext()?.requestExit;
  if (requestExit !== undefined) {
    void requestExit();
    return;
  }
  const current = readPersistedPrPreviewState(userDataDir);
  writePersistedPrPreviewState(userDataDir, {
    ...current,
    active: null,
    bootFailures: 0,
    lastBootError: undefined,
  });
  scheduleDesktopRelaunch();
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

export function bootActivePrPreview(deps: BootPrPreviewDeps = {}): boolean {
  if (getPrPreviewRuntimeContext() !== null) {
    return false;
  }

  const hostVersion = deps.hostVersion ?? app.getVersion();
  const isPackaged = deps.isPackaged ?? app.isPackaged;
  if (!isCanaryChannelEnabled(hostVersion, isPackaged)) {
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
  setPrPreviewRuntimeContext(runtimeContext);
  delete env['KIMI_RENDERER_DEV_URL'];
  delete env['KIMI_DESKTOP_RENDERER_URL'];
  injectHostNodeModulesPath(hostAppPath);

  if (deps.installHooks !== undefined) {
    deps.installHooks(userDataDir, activeInfo);
  } else {
    installHostEscapeMenu(userDataDir, activeInfo);
    installBootWatchdog(userDataDir);
  }

  const bundleMainPath = join(bundleDir, 'out', 'main.cjs');
  const loadMain =
    deps.loadBundleMain ??
    ((entryPath: string): void => {
      const bundleRequire = createRequire(entryPath);
      bundleRequire(entryPath);
    });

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
