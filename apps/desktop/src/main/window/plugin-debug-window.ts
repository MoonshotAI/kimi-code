import { join } from 'node:path';

import { app, BrowserWindow, shell } from 'electron';

import { deepLinkSchemeAvailable } from '../app/deep-link';
import { e2eWindowMode } from '../app/e2e-mode';
import { rendererDevBase, rendererUrl } from '../app/protocol';
import { screenBackgroundColor } from '../app/screens';
import { isLinuxNativeTitleBar } from '../app/ui-state';
import { log } from '../diagnostics/log';
import { embeddedServerOrigin } from '../server/connect';
import { serverRequestTarget } from '../server/region';
import { installEmbeddedServerAuthInjection, registerAppWebContents } from '../server/server-auth';
import { installEditableContextMenu } from '../shell/context-menu';
import { installExternalLinkGuard } from '../shell/external-links';
import { isAppRendererUrl, windowsWindowOptions } from './main-window';
import { attachWindowDiagnostics } from './window-diagnostics';
import { getMainWindow, installQuitWatch, isMarkedQuitting, onMainWindowGone } from './window-registry';

export interface OpenPluginDebugWindowOptions {
  pluginId: string;
  pluginName?: string;
}

export interface OpenPluginDebugWindowResult {
  opened: boolean;
  reused: boolean;
}

const debugWindows = new Map<string, BrowserWindow>();
let debugQuitWatchInstalled = false;

function ensureDebugQuitWatch(): void {
  if (debugQuitWatchInstalled) return;
  debugQuitWatchInstalled = true;
  installQuitWatch();
  app.on('before-quit', () => {
    if (isMarkedQuitting()) {
      closeAllPluginDebugWindows();
    }
  });
  onMainWindowGone(() => {
    if (getMainWindow() === null) {
      closeAllPluginDebugWindows();
    }
  });
}

export function formatPluginDebugWindowTitle(pluginId: string, pluginName?: string): string {
  const normalizedName = typeof pluginName === 'string' ? pluginName.trim() : '';
  return `[Plugin Debug] ${normalizedName || pluginId}`;
}

export function resolvePluginDebugRendererUrl(pluginId: string): string | null {
  const mainWin = getMainWindow();
  if (mainWin !== null && !mainWin.isDestroyed() && !mainWin.webContents.isDestroyed()) {
    const currentUrl = mainWin.webContents.getURL();
    if (typeof currentUrl === 'string' && isAppRendererUrl(currentUrl)) {
      try {
        const parsed = new URL(currentUrl);
        parsed.searchParams.set('pluginDebug', pluginId);
        if (parsed.searchParams.has('kimi_vibrancy')) {
          parsed.searchParams.set('kimi_vibrancy', '0');
        }
        if (parsed.searchParams.has('kimi_desktop')) {
          parsed.searchParams.set('kimi_onboarded', '1');
        }
        return parsed.toString();
      } catch {}
    }
  }

  const embeddedOrigin = embeddedServerOrigin();
  const target = serverRequestTarget();
  const origin = embeddedOrigin ?? target?.baseUrl ?? null;
  if (origin === null) return null;

  const devBase = app.isPackaged ? undefined : rendererDevBase(process.env['KIMI_RENDERER_DEV_URL']);
  const baseRendererUrl = rendererUrl(
    origin,
    undefined,
    devBase,
    true,
    false,
    embeddedOrigin !== null,
    isLinuxNativeTitleBar(),
  );
  try {
    const parsed = new URL(baseRendererUrl);
    parsed.searchParams.set('pluginDebug', pluginId);
    return parsed.toString();
  } catch {
    return `${baseRendererUrl}${baseRendererUrl.includes('?') ? '&' : '?'}pluginDebug=${encodeURIComponent(pluginId)}`;
  }
}

export function getPluginDebugWindow(pluginId: string): BrowserWindow | null {
  const normalizedId = pluginId.trim();
  if (normalizedId === '') return null;
  const existing = debugWindows.get(normalizedId);
  if (existing === undefined) return null;
  if (existing.isDestroyed()) {
    debugWindows.delete(normalizedId);
    return null;
  }
  return existing;
}

export function openPluginDebugWindow(options: OpenPluginDebugWindowOptions): OpenPluginDebugWindowResult {
  const pluginId = options.pluginId.trim();
  if (pluginId === '') {
    return { opened: false, reused: false };
  }

  const existing = getPluginDebugWindow(pluginId);
  if (existing !== null) {
    if (typeof options.pluginName === 'string' && options.pluginName.trim() !== '') {
      existing.setTitle(formatPluginDebugWindowTitle(pluginId, options.pluginName));
    }
    if (existing.isMinimized()) {
      existing.restore();
    }
    existing.show();
    existing.focus();
    return { opened: true, reused: true };
  }

  const targetUrl = resolvePluginDebugRendererUrl(pluginId);
  if (targetUrl === null) {
    return { opened: false, reused: false };
  }

  ensureDebugQuitWatch();
  const title = formatPluginDebugWindowTitle(pluginId, options.pluginName);
  const debugWin = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 720,
    minHeight: 480,
    title,
    backgroundColor: screenBackgroundColor(),
    ...windowsWindowOptions(process.platform, app.isPackaged, __dirname, process.resourcesPath),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      ...(deepLinkSchemeAvailable() ? { additionalArguments: ['--kimi-session-links'] } : {}),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  debugWindows.set(pluginId, debugWin);
  debugWin.once('closed', () => {
    if (debugWindows.get(pluginId) === debugWin) {
      debugWindows.delete(pluginId);
    }
  });

  installEmbeddedServerAuthInjection(debugWin.webContents.session);
  registerAppWebContents(debugWin.webContents);
  installExternalLinkGuard(debugWin.webContents, (url) => shell.openExternal(url), serverRequestTarget);
  installEditableContextMenu(debugWin.webContents);
  attachWindowDiagnostics(debugWin.webContents);

  debugWin.webContents.on('page-title-updated', (event) => {
    event.preventDefault();
  });

  if (e2eWindowMode() === null) {
    debugWin.webContents.openDevTools({ mode: 'right' });
  }

  void debugWin.loadURL(targetUrl).catch((error: unknown) => {
    log.error('[kimi-desktop] plugin debug window load failed', error);
  });

  return { opened: true, reused: false };
}

export function closeAllPluginDebugWindows(): void {
  const activeWindows = Array.from(debugWindows.values());
  debugWindows.clear();
  for (const win of activeWindows) {
    if (win.isDestroyed()) continue;
    try {
      if (typeof win.destroy === 'function') {
        win.destroy();
      } else {
        win.close();
      }
    } catch {}
  }
}
