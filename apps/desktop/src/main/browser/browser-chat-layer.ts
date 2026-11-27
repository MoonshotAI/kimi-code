import { app, WebContentsView } from 'electron';
import type { Rectangle, View, WebContents } from 'electron';
import { join } from 'node:path';

import type { BrowserChatLayerCommand, BrowserChatLayerEvent, BrowserChatLayerUpdate } from '../../shared/browser-chat-layer';
import { rendererDevBase } from '../app/protocol';
import { log } from '../diagnostics/log';
import { registerAppWebContents } from '../server/server-auth';
import { IPC } from '../ipc/ipc-channels';
import type { MainWindow } from '../window/main-window';
import { isBrowserOverlayView } from './browser-overlay';

interface BrowserChatLayerEntry {
  host: MainWindow;
  view: WebContentsView;
  ready: boolean;
  visible: boolean;
  layout: { width: number; height: number } | null;
}

let hostWindow: MainWindow | null = null;
let entry: BrowserChatLayerEntry | null = null;
let lastUpdate: BrowserChatLayerUpdate | null = null;
let launchSearch = '';

export function setBrowserChatLayerLaunchUrl(rendererUrl: string): void {
  try {
    launchSearch = new URL(rendererUrl).search;
  } catch {
    launchSearch = '';
  }
  if (entry !== null) destroyEntry();
}

function layerUrl(): string {
  const devBase = app.isPackaged ? undefined : rendererDevBase(process.env['KIMI_RENDERER_DEV_URL']);
  const url = new URL(devBase === undefined ? 'app://renderer/browser-chat-layer.html' : new URL('browser-chat-layer.html', devBase).toString());
  url.search = launchSearch;
  return url.toString();
}

function hostZoom(host: MainWindow): number {
  try {
    const factor = host.webContents.getZoomFactor();
    return Number.isFinite(factor) && factor > 0 ? factor : 1;
  } catch {
    return 1;
  }
}

function scaledBounds(bounds: BrowserChatLayerUpdate['bounds'], zoom: number): Rectangle {
  const left = Math.floor(bounds.x * zoom);
  const top = Math.floor(bounds.y * zoom);
  return {
    x: left,
    y: top,
    width: Math.max(1, Math.ceil((bounds.x + bounds.width) * zoom) - left),
    height: Math.max(1, Math.ceil((bounds.y + bounds.height) * zoom) - top),
  };
}

function liveEntry(): BrowserChatLayerEntry | null {
  const current = entry;
  if (current === null) return null;
  if (current.host.isDestroyed() || current.view.webContents.isDestroyed()) {
    destroyEntry();
    return null;
  }
  return current;
}

function destroyEntry(): void {
  const current = entry;
  entry = null;
  if (current === null) return;
  if (!current.host.isDestroyed()) current.host.contentView.removeChildView(current.view);
  if (!current.view.webContents.isDestroyed()) current.view.webContents.close();
}

function ensureEntry(): BrowserChatLayerEntry | null {
  const existing = liveEntry();
  if (existing !== null) return existing;
  const host = hostWindow;
  if (host === null || host.isDestroyed()) return null;
  const view = new WebContentsView({
    webPreferences: {
      preload: join(__dirname, 'browser-chat-layer-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  registerAppWebContents(view.webContents);
  view.setBackgroundColor('#00000000');
  view.setVisible(false);
  view.setBounds({ x: 0, y: 0, width: 1, height: 1 });
  host.contentView.addChildView(view);
  const created: BrowserChatLayerEntry = { host, view, ready: false, visible: false, layout: null };
  entry = created;
  const initialUrl = layerUrl();
  view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  view.webContents.on('will-navigate', (event, url) => {
    if (url !== initialUrl) event.preventDefault();
  });
  const resetStrayPage = (_event: unknown, url: string): void => {
    if (entry !== created || new URL(url).pathname === new URL(initialUrl).pathname) return;
    created.ready = false;
    created.visible = false;
    view.setVisible(false);
    void view.webContents.loadURL(initialUrl).catch(() => undefined);
  };
  view.webContents.on('did-navigate', resetStrayPage);
  view.webContents.on('did-navigate-in-page', resetStrayPage);
  view.webContents.once('destroyed', () => {
    if (entry === created) entry = null;
  });
  view.webContents.on('render-process-gone', () => {
    if (entry === created) destroyEntry();
  });
  void view.webContents.loadURL(initialUrl).catch((error: unknown) => {
    log.error(`[kimi-desktop] browser chat layer failed to load: ${String(error)}`);
    if (entry === created) destroyEntry();
  });
  return created;
}

function emulateLayoutWidth(current: BrowserChatLayerEntry, width: number, bounds: Rectangle): void {
  const next = width > bounds.width ? { width, height: bounds.height } : null;
  const previous = current.layout;
  if (next?.width === previous?.width && next?.height === previous?.height) return;
  current.layout = next;
  if (next === null) {
    current.view.webContents.disableDeviceEmulation();
    return;
  }
  current.view.webContents.enableDeviceEmulation({
    screenPosition: 'desktop',
    screenSize: { width: 0, height: 0 },
    viewPosition: { x: 0, y: 0 },
    deviceScaleFactor: 0,
    viewSize: next,
    scale: 1,
  });
}

function raiseAboveBrowsers(current: BrowserChatLayerEntry): void {
  const contentView = current.host.contentView;
  const children = contentView.children;
  const index = children.indexOf(current.view);
  const others = children.filter((child) => child !== current.view);
  const overlayIndex = others.findIndex((child) => isBrowserOverlayView(child));
  const target = overlayIndex < 0 ? others.length : overlayIndex;
  if (index === target) return;
  if (index >= 0) contentView.removeChildView(current.view);
  contentView.addChildView(current.view, target);
}

function hide(current: BrowserChatLayerEntry): void {
  if (!current.visible) return;
  const hadFocus = current.view.webContents.isFocused();
  current.visible = false;
  current.view.setVisible(false);
  if (hadFocus && current.host.isFocused() && !current.host.webContents.isDestroyed()) current.host.webContents.focus();
}

function apply(): void {
  const update = lastUpdate;
  if (update === null) return;
  if (!update.visible) {
    const current = liveEntry();
    if (current !== null) hide(current);
    return;
  }
  const current = ensureEntry();
  if (current === null) return;
  const zoom = hostZoom(current.host);
  if (Math.abs(current.view.webContents.getZoomFactor() - zoom) > 0.001) current.view.webContents.setZoomFactor(zoom);
  const bounds = scaledBounds(update.bounds, zoom);
  current.view.setBounds(bounds);
  emulateLayoutWidth(current, Math.round(update.view.viewport.width * zoom), bounds);
  current.view.webContents.send(IPC.browserChatLayerView, update.view);
  if (!current.ready) return;
  raiseAboveBrowsers(current);
  if (!current.visible) {
    current.visible = true;
    current.view.setVisible(true);
  }
}

export function isBrowserChatLayerView(view: View): boolean {
  return entry !== null && entry.view === view;
}

export function isBrowserChatLayerSender(contents: WebContents): boolean {
  return entry !== null && entry.view.webContents === contents;
}

export function setBrowserChatLayer(update: BrowserChatLayerUpdate): void {
  lastUpdate = update;
  apply();
}

export function markBrowserChatLayerReady(contents: WebContents): void {
  const current = liveEntry();
  if (current === null || current.view.webContents !== contents) return;
  current.ready = true;
  current.layout = null;
  apply();
}

export function forwardBrowserChatLayerEvent(contents: WebContents, event: BrowserChatLayerEvent): void {
  const current = liveEntry();
  if (current === null || current.view.webContents !== contents || current.host.webContents.isDestroyed()) return;
  current.host.webContents.send(IPC.browserChatLayerEvent, event);
}

export function sendBrowserChatLayerCommand(command: BrowserChatLayerCommand): void {
  const current = liveEntry();
  if (current === null || !current.ready) return;
  current.view.webContents.send(IPC.browserChatLayerCommand, command);
}

export function attachBrowserChatLayerWindow(win: MainWindow): void {
  if (hostWindow !== null && hostWindow !== win) destroyEntry();
  hostWindow = win;
  win.webContents.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    lastUpdate = null;
    const current = liveEntry();
    if (current !== null) hide(current);
  });
  win.once('closed', () => {
    if (hostWindow !== win) return;
    destroyEntry();
    hostWindow = null;
    lastUpdate = null;
  });
}
